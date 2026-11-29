/** Database filters that mirror policy.ts, used where the database must do the narrowing. */
import type { Filter } from 'mongodb';
import type { DocumentRecord } from './db.ts';
import type { Actor } from './policy.ts';

function grantedTo(actor: Actor, extra: object = {}): Filter<DocumentRecord>[] {
  return [
    { grants: { $elemMatch: { principalType: 'user', principalId: actor.id, ...extra } } },
    { grants: { $elemMatch: { principalType: 'group', principalId: { $in: actor.groupIds }, ...extra } } },
  ];
}

const notExpired = (now: Date): Filter<DocumentRecord> => ({ $or: [{ purgeAt: null }, { purgeAt: { $gt: now } }] });

export function visibleFilter(actor: Actor, now: Date): Filter<DocumentRecord> {
  if (actor.role === 'admin') return notExpired(now);
  return { $and: [notExpired(now), { $or: [{ ownerId: actor.id }, ...grantedTo(actor)] }] };
}

/** The main list: live documents, plus name-only entries for trashed ones shared with me. */
export function documentsViewFilter(actor: Actor, now: Date): Filter<DocumentRecord> {
  const stateFilter: Filter<DocumentRecord> = actor.role === 'admin'
    ? { deletedAt: null }
    : { $or: [{ deletedAt: null }, { ownerId: { $ne: actor.id } }] };
  return { $and: [visibleFilter(actor, now), stateFilter] };
}

/** The trash area: only what I own (or everything, for an admin). */
export function trashViewFilter(actor: Actor, now: Date): Filter<DocumentRecord> {
  const mine: Filter<DocumentRecord> = actor.role === 'admin' ? {} : { ownerId: actor.id };
  return { $and: [visibleFilter(actor, now), { deletedAt: { $ne: null } }, mine] };
}

/** Re-applied inside the write that adds a version, so a just-revoked right cannot commit. */
export function canUploadFilter(actor: Actor): Filter<DocumentRecord> {
  if (actor.role === 'admin') return {};
  return { $or: [{ ownerId: actor.id }, ...grantedTo(actor, { level: 'edit' })] };
}
