/** A real app, real MongoDB (throwaway database), real files (temp dir) and a movable clock. */
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { createApp } from '../src/server/app.ts';
import { createSession, SESSION_COOKIE } from '../src/server/auth.ts';
import { collections, connect, type DocumentRecord, type GrantRecord } from '../src/server/db.ts';
import type { Deps } from '../src/server/route.ts';
import { seedUsers } from '../src/server/seed.ts';
import { createStorage } from '../src/server/storage.ts';
import type { GrantLevel, Role } from '../src/shared/types.ts';

export type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

export async function startWorld() {
  const root = await mkdtemp(path.join(tmpdir(), 'ds-test-'));
  const dbName = `ds_test_${randomUUID().slice(0, 8)}`;
  const { client, db } = await connect(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017', dbName);
  const storage = createStorage(root);
  await storage.init();
  let offset = 0;
  const deps: Deps = {
    db: collections(db), storage, secureCookies: false, now: () => new Date(Date.now() + offset),
  };
  await seedUsers(deps.db);
  const server: Server = createApp(deps, path.join(root, 'no-client')).listen(0);

  const userId = async (username: string) => {
    const user = await deps.db.users.findOne({ username });
    if (!user) throw new Error(`No test user ${username}`);
    return user._id;
  };

  const addUser = async (username: string, role: Role) => {
    const _id = new ObjectId();
    await deps.db.users.insertOne({ _id, username, displayName: username, role, passwordHash: 'unusable' });
    return _id;
  };

  /** A signed-in client. Pass null for an anonymous one. */
  const as = async (username: string | null) => {
    const cookie = username
      ? `${SESSION_COOKIE}=${await createSession(deps.db, await userId(username), deps.now())}`
      : '';
    return (method: Method, url: string) =>
      request(server)[method](`/api${url}`).set('Cookie', cookie).set('x-requested-with', 'workspace');
  };

  const makeDoc = async (owner: ObjectId, options: {
    filename?: string; grants?: { id: ObjectId; level: GrantLevel; type?: 'user' | 'group' }[]; trashed?: boolean;
  } = {}): Promise<DocumentRecord> => {
    const source = path.join(storage.tmpDir, randomUUID());
    await writeFile(source, 'hello\n');
    const storageKey = await storage.adopt(source);
    const now = deps.now();
    const grants: GrantRecord[] = (options.grants ?? []).map((g) => ({
      principalType: g.type ?? 'user', principalId: g.id, level: g.level, grantedBy: owner, grantedAt: now,
    }));
    const doc: DocumentRecord = {
      _id: new ObjectId(), ownerId: owner, filename: options.filename ?? 'notes.txt', type: 'txt', size: 6,
      createdAt: now, updatedAt: now, lastVersion: 1,
      versions: [{ n: 1, storageKey, size: 6, originalName: 'notes.txt', uploadedBy: owner, uploadedAt: now }],
      grants,
      deletedAt: options.trashed ? now : null, deletedBy: options.trashed ? owner : null,
      purgeAt: options.trashed ? new Date(now.getTime() + 7 * 86_400_000) : null, linkEpoch: 0,
    };
    await deps.db.documents.insertOne(doc);
    return doc;
  };

  return {
    deps, server, userId, addUser, as, makeDoc,
    advance: (ms: number) => { offset += ms; },
    files: () => readdir(path.join(root, 'files')),
    tmpFiles: () => readdir(path.join(root, 'tmp')),
    async stop() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await db.dropDatabase();
      await client.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

export type World = Awaited<ReturnType<typeof startWorld>>;
