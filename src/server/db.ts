import { MongoClient, type Collection, type Db, type ObjectId } from 'mongodb';
import type { FileType, GrantLevel, PrincipalType, Role } from '../shared/types.ts';

export interface UserRecord { _id: ObjectId; username: string; displayName: string; passwordHash: string; role: Role }
export interface SessionRecord { _id: string; userId: ObjectId; expiresAt: Date }
export interface GroupRecord { _id: ObjectId; name: string; nameLower: string; memberIds: ObjectId[]; createdAt: Date }
export interface VersionRecord {
  n: number; storageKey: string; size: number; originalName: string; uploadedBy: ObjectId; uploadedAt: Date;
}
export interface GrantRecord {
  principalType: PrincipalType; principalId: ObjectId; level: GrantLevel; grantedBy: ObjectId; grantedAt: Date;
}
export interface DocumentRecord {
  _id: ObjectId;
  ownerId: ObjectId;
  filename: string;
  type: FileType;
  size: number;
  createdAt: Date;
  updatedAt: Date;
  lastVersion: number;
  versions: VersionRecord[];
  grants: GrantRecord[];
  deletedAt: Date | null;
  deletedBy: ObjectId | null;
  purgeAt: Date | null;
  /** Bumped on every delete; links made under an older value are dead for good. */
  linkEpoch: number;
}
export interface LinkRecord {
  _id: ObjectId; tokenHash: string; documentId: ObjectId; versionN: number; linkEpoch: number;
  createdBy: ObjectId; createdAt: Date; expiresAt: Date; revokedAt: Date | null;
}

export interface MetaRecord { _id: string; value: string }

export interface Collections {
  meta: Collection<MetaRecord>;
  users: Collection<UserRecord>;
  sessions: Collection<SessionRecord>;
  groups: Collection<GroupRecord>;
  documents: Collection<DocumentRecord>;
  links: Collection<LinkRecord>;
}

export function collections(db: Db): Collections {
  return {
    meta: db.collection<MetaRecord>('meta'),
    users: db.collection<UserRecord>('users'),
    sessions: db.collection<SessionRecord>('sessions'),
    groups: db.collection<GroupRecord>('groups'),
    documents: db.collection<DocumentRecord>('documents'),
    links: db.collection<LinkRecord>('shareLinks'),
  };
}

export async function ensureIndexes(c: Collections): Promise<void> {
  await Promise.all([
    c.users.createIndex({ username: 1 }, { unique: true }),
    c.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.groups.createIndex({ nameLower: 1 }, { unique: true }),
    c.groups.createIndex({ memberIds: 1 }),
    c.documents.createIndex({ ownerId: 1, updatedAt: -1 }),
    c.documents.createIndex({ 'grants.principalId': 1, updatedAt: -1 }),
    c.documents.createIndex({ updatedAt: -1 }),
    c.documents.createIndex({ purgeAt: 1 }),
    c.documents.createIndex({ 'versions.storageKey': 1 }),
    c.links.createIndex({ tokenHash: 1 }, { unique: true }),
    c.links.createIndex({ documentId: 1 }),
  ]);
}

export async function connect(uri: string, dbName: string) {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
  await client.connect();
  const db = client.db(dbName);
  await ensureIndexes(collections(db));
  return { client, db };
}
