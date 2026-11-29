import { randomUUID } from 'node:crypto';
import type { Filter } from 'mongodb';
import type { DocumentRecord } from './db.ts';
import type { Deps } from './route.ts';

export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const ORPHAN_AGE_MS = 60 * 60 * 1000;

/** Delete the record first, then the files: a crash can only leave orphans, never dangling records. */
export async function purgeOne(deps: Deps, filter: Filter<DocumentRecord>): Promise<boolean> {
  const doc = await deps.db.documents.findOneAndDelete({ $and: [filter, { deletedAt: { $ne: null } }] });
  if (!doc) return false;
  await deps.db.links.deleteMany({ documentId: doc._id });
  for (const version of doc.versions) {
    await deps.storage.remove(version.storageKey).catch((error) => console.error('Orphan left for sweeper', error));
  }
  return true;
}

/**
 * Orphan cleanup deletes whatever the database does not mention, so pointing the app at the wrong
 * (or a freshly wiped) database must not be enough to destroy files. Both sides carry the same id.
 */
async function storageMatchesDatabase({ db, storage }: Deps): Promise<boolean> {
  const [onDisk, record] = await Promise.all([storage.readId(), db.meta.findOne({ _id: 'storage-id' })]);
  if (onDisk || record) return onDisk === record?.value;
  const id = randomUUID();
  await db.meta.insertOne({ _id: 'storage-id', value: id });
  await storage.writeId(id);
  return true;
}

export async function sweep(deps: Deps) {
  const now = deps.now();
  let purged = 0;
  while (await purgeOne(deps, { purgeAt: { $lte: now } })) purged += 1;

  const cutoff = new Date(now.getTime() - ORPHAN_AGE_MS);
  let orphans = 0;
  const paired = await storageMatchesDatabase(deps);
  if (!paired) console.warn('Storage folder does not belong to this database: orphan cleanup skipped.');
  const keys = paired ? await deps.storage.olderThan('files', cutoff) : [];
  for (let i = 0; i < keys.length; i += 500) {
    const batch = keys.slice(i, i + 500);
    const referenced = new Set<string>(
      await deps.db.documents.distinct('versions.storageKey', { 'versions.storageKey': { $in: batch } }),
    );
    for (const key of batch.filter((k) => !referenced.has(k))) {
      await deps.storage.remove(key);
      orphans += 1;
    }
  }
  for (const file of await deps.storage.olderThan('tmp', cutoff)) await deps.storage.removeTmp(file);
  return { purged, orphans };
}
