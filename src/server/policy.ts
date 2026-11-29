/**
 * Every document access decision is made here. No I/O, no Express: just data in, answer out.
 * The role is always the ceiling; ownership and grants only matter underneath it.
 */
import type { ObjectId } from 'mongodb';
import type { DocAction, GrantLevel, Role } from '../shared/types.ts';
import type { DocumentRecord } from './db.ts';

export interface Actor { id: ObjectId; role: Role; groupIds: ObjectId[] }

export type Decision = 'allow' | 'not_found' | 'forbidden' | 'wrong_state';

const WRITE_ACTIONS: DocAction[] = ['upload_version', 'share', 'delete', 'manage_links'];
const TRASH_ACTIONS: DocAction[] = ['restore', 'purge'];

/** Most generous of the direct grant and all group grants. */
export function grantLevelFor(actor: Actor, doc: DocumentRecord): GrantLevel | null {
  let level: GrantLevel | null = null;
  for (const grant of doc.grants) {
    const applies = grant.principalType === 'user'
      ? grant.principalId.equals(actor.id)
      : actor.groupIds.some((id) => id.equals(grant.principalId));
    if (!applies) continue;
    if (grant.level === 'edit') return 'edit';
    level = 'view';
  }
  return level;
}

export function isOwnerOrAdmin(actor: Actor, doc: DocumentRecord): boolean {
  return actor.role === 'admin' || doc.ownerId.equals(actor.id);
}

/** What this person may ever do with this document, ignoring whether it is trashed. */
function entitlements(actor: Actor, doc: DocumentRecord): Set<DocAction> {
  const owner = doc.ownerId.equals(actor.id);
  const grant = grantLevelFor(actor, doc);
  if (actor.role !== 'admin' && !owner && !grant) return new Set();

  const allowed = new Set<DocAction>(['see', 'view']);
  if (actor.role === 'viewer') return allowed;
  if (isOwnerOrAdmin(actor, doc)) {
    for (const action of [...WRITE_ACTIONS, ...TRASH_ACTIONS]) allowed.add(action);
  } else if (grant === 'edit') {
    allowed.add('upload_version');
  }
  return allowed;
}

export function decide(actor: Actor, doc: DocumentRecord, action: DocAction, now: Date): Decision {
  // Past its purge time a document no longer exists, even if the sweeper has not run yet.
  if (doc.purgeAt && doc.purgeAt <= now) return 'not_found';
  const allowed = entitlements(actor, doc);
  if (!allowed.has('see')) return 'not_found';
  if (!allowed.has(action)) return 'forbidden';

  if (doc.deletedAt) {
    if (action === 'view' && !isOwnerOrAdmin(actor, doc)) return 'forbidden';
    if (WRITE_ACTIONS.includes(action)) return 'wrong_state';
  } else if (TRASH_ACTIONS.includes(action)) {
    return 'wrong_state';
  }
  return 'allow';
}

const ALL_ACTIONS: DocAction[] = ['see', 'view', ...WRITE_ACTIONS, ...TRASH_ACTIONS];

export function permissionsFor(actor: Actor, doc: DocumentRecord, now: Date): DocAction[] {
  return ALL_ACTIONS.filter((action) => decide(actor, doc, action, now) === 'allow');
}

/** Returns the reason a grant is refused, or null if it is acceptable. */
export function grantRefusal(actor: Actor, level: GrantLevel, targetRole: Role | 'group'): string | null {
  if (level === 'edit' && targetRole === 'viewer') return 'Viewers can never be given edit access.';
  if (level === 'edit' && actor.role !== 'admin') return 'Editors can only share with view access.';
  return null;
}
