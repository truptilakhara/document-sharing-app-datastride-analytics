import { ObjectId } from 'mongodb';
import { z } from 'zod';
import type { DocumentListDto } from '../../shared/types.ts';
import { canUploadFilter, documentsViewFilter, trashViewFilter } from '../access.ts';
import type { DocumentRecord, VersionRecord } from '../db.ts';
import { sendFile } from '../download.ts';
import { conflict, notFound } from '../errors.ts';
import { documentDetail, documentDto, userNames } from '../present.ts';
import { route, type Deps } from '../route.ts';
import { purgeOne, RETENTION_MS } from '../trash.ts';

export const MAX_VERSIONS = 500;
const PAGE_SIZE = 20;

const listQuery = z.object({
  view: z.enum(['documents', 'trash']).default('documents'),
  q: z.string().max(200).default(''),
  type: z.enum(['pdf', 'csv', 'txt']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function download(deps: Deps, res: Parameters<typeof sendFile>[0], doc: DocumentRecord, n: number) {
  const version = doc.versions.find((v) => v.n === n);
  if (!version) throw notFound();
  const filename = n === doc.lastVersion ? doc.filename : doc.filename.replace(/(\.[^.]+)$/, `-v${n}$1`);
  await sendFile(res, deps.storage, version, doc.type, filename, 'attachment');
}

export const documentRoutes = () => [
  route({
    method: 'get', path: '/documents', access: { kind: 'signedIn' },
    async handler({ deps, req, res, actor }) {
      const { view, q, type, page } = listQuery.parse(req.query);
      const now = deps.now();
      const base = view === 'trash' ? trashViewFilter(actor, now) : documentsViewFilter(actor, now);
      // Search and type narrow the access filter inside the database, so totals cannot leak.
      const filter = {
        $and: [
          base,
          q ? { filename: { $regex: escapeRegex(q), $options: 'i' } } : {},
          type ? { type } : {},
        ],
      };
      const [docs, total] = await Promise.all([
        deps.db.documents.find(filter).sort({ updatedAt: -1, _id: -1 })
          .skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).toArray(),
        deps.db.documents.countDocuments(filter),
      ]);
      const nameOf = await userNames(deps.db, docs.flatMap((d) => [d.ownerId, d.deletedBy]));
      const body: DocumentListDto = {
        items: docs.map((d) => documentDto(actor, d, nameOf, now)), total, page, pageSize: PAGE_SIZE,
      };
      res.json(body);
    },
  }),

  route({
    method: 'post', path: '/documents', access: { kind: 'role', roles: ['admin', 'editor'] }, upload: true,
    async handler({ deps, res, actor, file }) {
      const upload = file!;
      const storageKey = await deps.storage.adopt(upload.path);
      const now = deps.now();
      const doc: DocumentRecord = {
        _id: new ObjectId(), ownerId: actor.id, filename: upload.filename, type: upload.type, size: upload.size,
        createdAt: now, updatedAt: now, lastVersion: 1,
        versions: [{ n: 1, storageKey, size: upload.size, originalName: upload.filename, uploadedBy: actor.id, uploadedAt: now }],
        grants: [], deletedAt: null, deletedBy: null, purgeAt: null, linkEpoch: 0,
      };
      try {
        await deps.db.documents.insertOne(doc);
      } catch (error) {
        await deps.storage.remove(storageKey);
        throw error;
      }
      res.status(201).json(await documentDetail(deps.db, actor, doc, now));
    },
  }),

  route({
    method: 'get', path: '/documents/:id', access: { kind: 'document', action: 'see' },
    async handler({ deps, res, actor, doc }) {
      res.json(await documentDetail(deps.db, actor, doc, deps.now()));
    },
  }),

  route({
    method: 'get', path: '/documents/:id/content', access: { kind: 'document', action: 'view' },
    async handler({ deps, res, doc }) {
      await download(deps, res, doc, doc.lastVersion);
    },
  }),

  route({
    method: 'get', path: '/documents/:id/versions/:n/content', access: { kind: 'document', action: 'view' },
    async handler({ deps, req, res, doc }) {
      await download(deps, res, doc, Number(req.params.n));
    },
  }),

  route({
    method: 'post', path: '/documents/:id/versions',
    access: { kind: 'document', action: 'upload_version' }, upload: true,
    async handler({ deps, res, actor, doc, file }) {
      const upload = file!;
      if (upload.type !== doc.type) {
        throw conflict(`A new version must also be a ${doc.type.toUpperCase()} file.`, 'TYPE_MISMATCH');
      }
      const storageKey = await deps.storage.adopt(upload.path);
      const now = deps.now();
      // $literal stops a filename such as "$ownerId.txt" being read as a field path.
      const version = Object.fromEntries(Object.entries({
        storageKey, size: upload.size, originalName: upload.filename, uploadedBy: actor.id, uploadedAt: now,
      } satisfies Omit<VersionRecord, 'n'>).map(([key, value]) => [key, { $literal: value }]));
      let updated: DocumentRecord | null = null;
      try {
        // One atomic write allocates the number and appends, so concurrent uploads both survive.
        updated = await deps.db.documents.findOneAndUpdate(
          { $and: [
            { _id: doc._id, deletedAt: null, [`versions.${MAX_VERSIONS - 1}`]: { $exists: false } },
            canUploadFilter(actor),
          ] },
          [
            { $set: { lastVersion: { $add: ['$lastVersion', 1] } } },
            { $set: {
              versions: { $concatArrays: ['$versions', [{ n: '$lastVersion', ...version }]] },
              size: { $literal: upload.size },
              updatedAt: { $literal: now },
            } },
          ],
          { returnDocument: 'after' },
        );
      } finally {
        if (!updated) await deps.storage.remove(storageKey);
      }
      if (!updated) {
        throw conflict('The document changed while you were uploading (deleted, access removed, or version limit reached).');
      }
      res.status(201).json(await documentDetail(deps.db, actor, updated, now));
    },
  }),

  route({
    method: 'delete', path: '/documents/:id', access: { kind: 'document', action: 'delete' },
    async handler({ deps, res, actor, doc }) {
      const now = deps.now();
      const result = await deps.db.documents.updateOne(
        { _id: doc._id, deletedAt: null },
        {
          $set: { deletedAt: now, deletedBy: actor.id, purgeAt: new Date(now.getTime() + RETENTION_MS) },
          $inc: { linkEpoch: 1 },
        },
      );
      if (!result.modifiedCount) throw conflict('This document is already in the trash.', 'WRONG_STATE');
      res.status(204).end();
    },
  }),

  route({
    method: 'post', path: '/documents/:id/restore', access: { kind: 'document', action: 'restore' },
    async handler({ deps, res, doc }) {
      const result = await deps.db.documents.updateOne(
        { _id: doc._id, deletedAt: { $ne: null }, purgeAt: { $gt: deps.now() } },
        { $set: { deletedAt: null, deletedBy: null, purgeAt: null } },
      );
      if (!result.modifiedCount) throw conflict('This document can no longer be restored.', 'WRONG_STATE');
      res.status(204).end();
    },
  }),

  route({
    method: 'delete', path: '/documents/:id/permanent', access: { kind: 'document', action: 'purge' },
    async handler({ deps, res, doc }) {
      if (!(await purgeOne(deps, { _id: doc._id }))) {
        throw conflict('This document is no longer in the trash.', 'WRONG_STATE');
      }
      res.status(204).end();
    },
  }),
];
