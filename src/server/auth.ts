import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { ObjectId } from 'mongodb';
import type { Collections, UserRecord } from './db.ts';
import type { Actor } from './policy.ts';

const derive = promisify(scrypt) as (password: string, salt: Buffer, length: number) => Promise<Buffer>;

export const SESSION_COOKIE = 'sid';
export const SESSION_MS = 8 * 60 * 60 * 1000;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt = '', key = ''] = stored.split(':');
  const expected = Buffer.from(key, 'hex');
  const actual = await derive(password, Buffer.from(salt, 'hex'), 64);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Collections, userId: ObjectId, now: Date): Promise<string> {
  const token = newToken();
  await db.sessions.insertOne({ _id: hashToken(token), userId, expiresAt: new Date(now.getTime() + SESSION_MS) });
  return token;
}

export async function actorFor(db: Collections, user: UserRecord): Promise<Actor> {
  const groups = await db.groups.find({ memberIds: user._id }, { projection: { _id: 1 } }).toArray();
  return { id: user._id, role: user.role, groupIds: groups.map((g) => g._id) };
}

/** Role and groups are read from the database on every call: nothing is cached. */
export async function resolveSession(db: Collections, token: unknown, now: Date) {
  if (typeof token !== 'string' || !token) return null;
  const session = await db.sessions.findOne({ _id: hashToken(token), expiresAt: { $gt: now } });
  if (!session) return null;
  const user = await db.users.findOne({ _id: session.userId });
  if (!user) return null;
  return { user, actor: await actorFor(db, user) };
}

/** In-memory throttle for failed logins. Per process only (see ARCHITECTURE section 9). */
export function createLoginThrottle(maxFailures = 10, windowMs = 5 * 60 * 1000) {
  const failures = new Map<string, { count: number; resetAt: number }>();
  const current = (key: string, now: Date) => {
    const entry = failures.get(key);
    if (entry && entry.resetAt <= now.getTime()) failures.delete(key);
    return failures.get(key);
  };
  return {
    blocked: (key: string, now: Date) => (current(key, now)?.count ?? 0) >= maxFailures,
    fail(key: string, now: Date) {
      if (failures.size > 10_000) failures.clear();
      const entry = current(key, now) ?? { count: 0, resetAt: now.getTime() + windowMs };
      entry.count += 1;
      failures.set(key, entry);
    },
    clear: (key: string) => void failures.delete(key),
  };
}
