import { ObjectId } from 'mongodb';
import { z } from 'zod';
import type { CreatedLinkDto, LinkDto, PublicLinkDto } from '../../shared/types.ts';
import { actorFor, hashToken, newToken } from '../auth.ts';
import type { DocumentRecord, LinkRecord } from '../db.ts';
import { sendFile } from '../download.ts';
import { AppError, notFound } from '../errors.ts';
import { userNames } from '../present.ts';
import { decide } from '../policy.ts';
import { objectId, route, type Deps } from '../route.ts';

export const MAX_LINK_MINUTES = 7 * 24 * 60;
const linkBody = z.object({ minutes: z.number().int().min(1).max(MAX_LINK_MINUTES) });

const ended = () => new AppError(410, 'LINK_ENDED', 'This link is no longer available.');
const expired = () => new AppError(410, 'LINK_EXPIRED', 'This link has expired.');

/** A link works only while the person who made it could still make it. */
async function creatorStillAllowed(deps: Deps, link: LinkRecord, doc: DocumentRecord) {
  const creator = await deps.db.users.findOne({ _id: link.createdBy });
  if (!creator) return false;
  return decide(await actorFor(deps.db, creator), doc, 'manage_links', deps.now()) === 'allow';
}

/** Every anonymous request passes through here; nothing about a link is remembered between calls. */
async function openLink(deps: Deps, token: unknown) {
  if (typeof token !== 'string' || !token || token.length > 100) throw notFound();
  const link = await deps.db.links.findOne({ tokenHash: hashToken(token) });
  if (!link) throw notFound();
  if (link.revokedAt) throw ended();
  if (link.expiresAt <= deps.now()) throw expired();
  const doc = await deps.db.documents.findOne({ _id: link.documentId });
  if (!doc || doc.deletedAt || doc.linkEpoch !== link.linkEpoch) throw ended();
  if (!(await creatorStillAllowed(deps, link, doc))) throw ended();
  const version = doc.versions.find((v) => v.n === link.versionN);
  if (!version) throw ended();
  return { link, doc, version };
}

export const linkRoutes = () => [
  route({
    method: 'get', path: '/documents/:id/links', access: { kind: 'document', action: 'manage_links' },
    async handler({ deps, res, doc }) {
      const links = await deps.db.links.find({
        documentId: doc._id, linkEpoch: doc.linkEpoch, revokedAt: null, expiresAt: { $gt: deps.now() },
      }).sort({ createdAt: -1 }).toArray();
      const nameOf = await userNames(deps.db, links.map((l) => l.createdBy));
      const body: LinkDto[] = await Promise.all(links.map(async (l) => ({
        id: l._id.toHexString(), createdByName: nameOf(l.createdBy), createdAt: l.createdAt.toISOString(),
        expiresAt: l.expiresAt.toISOString(), versionN: l.versionN,
        suspended: !(await creatorStillAllowed(deps, l, doc)),
      })));
      res.json(body);
    },
  }),

  route({
    method: 'post', path: '/documents/:id/links', access: { kind: 'document', action: 'manage_links' },
    async handler({ deps, req, res, user, doc }) {
      const { minutes } = linkBody.parse(req.body);
      const token = newToken();
      const now = deps.now();
      const link: LinkRecord = {
        _id: new ObjectId(), tokenHash: hashToken(token), documentId: doc._id, versionN: doc.lastVersion,
        linkEpoch: doc.linkEpoch, createdBy: user._id, createdAt: now,
        expiresAt: new Date(now.getTime() + minutes * 60_000), revokedAt: null,
      };
      await deps.db.links.insertOne(link);
      const body: CreatedLinkDto = {
        id: link._id.toHexString(), createdByName: user.displayName, createdAt: now.toISOString(),
        expiresAt: link.expiresAt.toISOString(), versionN: link.versionN, suspended: false,
        // The token sits in the fragment, which browsers never send to a server.
        path: `/s#${token}`,
      };
      res.status(201).json(body);
    },
  }),

  route({
    method: 'delete', path: '/documents/:id/links/:linkId', access: { kind: 'document', action: 'manage_links' },
    async handler({ deps, req, res, doc }) {
      // Matching on documentId stops a manager of one document revoking another's link.
      const result = await deps.db.links.updateOne(
        { _id: objectId(req.params.linkId), documentId: doc._id },
        { $set: { revokedAt: deps.now() } },
      );
      if (!result.matchedCount) throw notFound();
      res.status(204).end();
    },
  }),

  route({
    method: 'get', path: '/public/link', access: { kind: 'public' },
    async handler({ deps, req, res }) {
      const { link, doc, version } = await openLink(deps, req.get('x-share-token'));
      const body: PublicLinkDto = {
        filename: doc.filename, type: doc.type, size: version.size,
        expiresAt: link.expiresAt.toISOString(), serverTime: deps.now().toISOString(),
      };
      res.json(body);
    },
  }),

  route({
    method: 'get', path: '/public/link/content', access: { kind: 'public' },
    async handler({ deps, req, res }) {
      const { doc, version } = await openLink(deps, req.get('x-share-token'));
      await sendFile(res, deps.storage, version, doc.type, doc.filename, 'inline');
    },
  }),
];
