/** Turns database records into the exact fields a given person is allowed to receive. */
import type { ObjectId } from 'mongodb';
import type { DocumentDetailDto, DocumentDto, UserDto } from '../shared/types.ts';
import type { Collections, DocumentRecord, UserRecord } from './db.ts';
import { isOwnerOrAdmin, permissionsFor, type Actor } from './policy.ts';

export const userDto = (u: UserRecord): UserDto =>
  ({ id: u._id.toHexString(), username: u.username, displayName: u.displayName, role: u.role });

export async function userNames(db: Collections, ids: (ObjectId | null)[]) {
  const present = ids.filter((id): id is ObjectId => id !== null);
  const users = await db.users.find({ _id: { $in: present } }).toArray();
  const names = new Map(users.map((u) => [u._id.toHexString(), u.displayName]));
  return (id: ObjectId | null) => (id && names.get(id.toHexString())) || 'Unknown user';
}

type NameOf = Awaited<ReturnType<typeof userNames>>;

export function documentDto(actor: Actor, doc: DocumentRecord, nameOf: NameOf, now: Date): DocumentDto {
  const id = doc._id.toHexString();
  if (doc.deletedAt && !isOwnerOrAdmin(actor, doc)) {
    return {
      id, trashed: true, tombstone: true, filename: doc.filename,
      deletedAt: doc.deletedAt.toISOString(), deletedByName: nameOf(doc.deletedBy),
    };
  }
  const base = {
    id, filename: doc.filename, type: doc.type, size: doc.size, ownerName: nameOf(doc.ownerId),
    createdAt: doc.createdAt.toISOString(), updatedAt: doc.updatedAt.toISOString(),
    versionCount: doc.versions.length, permissions: permissionsFor(actor, doc, now),
  };
  if (!doc.deletedAt) return { ...base, trashed: false };
  return {
    ...base, trashed: true, tombstone: false, deletedAt: doc.deletedAt.toISOString(),
    deletedByName: nameOf(doc.deletedBy), purgeAt: doc.purgeAt!.toISOString(),
  };
}

export async function documentDetail(
  db: Collections, actor: Actor, doc: DocumentRecord, now: Date,
): Promise<DocumentDetailDto> {
  const nameOf = await userNames(db, [doc.ownerId, doc.deletedBy, ...doc.versions.map((v) => v.uploadedBy),
    ...doc.grants.filter((g) => g.principalType === 'user').map((g) => g.principalId)]);
  const dto = documentDto(actor, doc, nameOf, now);
  if (dto.trashed && dto.tombstone) return dto;

  // Who else has access is only shown to the people who manage it.
  let grants = null;
  if (isOwnerOrAdmin(actor, doc) && actor.role !== 'viewer') {
    const groupIds = doc.grants.filter((g) => g.principalType === 'group').map((g) => g.principalId);
    const groups = await db.groups.find({ _id: { $in: groupIds } }).toArray();
    grants = doc.grants.map((g) => ({
      principalType: g.principalType,
      principalId: g.principalId.toHexString(),
      name: g.principalType === 'user'
        ? nameOf(g.principalId)
        : groups.find((x) => x._id.equals(g.principalId))?.name ?? 'Unknown group',
      level: g.level,
    }));
  }
  const versions = [...doc.versions].sort((a, b) => b.n - a.n).map((v) => ({
    n: v.n, size: v.size, originalName: v.originalName,
    uploadedByName: nameOf(v.uploadedBy), uploadedAt: v.uploadedAt.toISOString(),
  }));
  return { ...dto, versions, grants };
}
