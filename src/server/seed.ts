/** Creates the four demo accounts. Safe to run again: existing accounts are left untouched. */
import { pathToFileURL } from 'node:url';
import { ObjectId } from 'mongodb';
import { hashPassword } from './auth.ts';
import { config } from './config.ts';
import { collections, connect, type Collections } from './db.ts';
import type { Role } from '../shared/types.ts';

export const DEMO_USERS: { username: string; displayName: string; role: Role; password: string }[] = [
  { username: 'alice', displayName: 'Alice', role: 'admin', password: 'alice-demo-123' },
  { username: 'bob', displayName: 'Bob', role: 'editor', password: 'bob-demo-123' },
  { username: 'charlie', displayName: 'Charlie', role: 'editor', password: 'charlie-demo-123' },
  { username: 'david', displayName: 'David', role: 'viewer', password: 'david-demo-123' },
];

export async function seedUsers(db: Collections) {
  for (const { password, ...user } of DEMO_USERS) {
    await db.users.updateOne(
      { username: user.username },
      { $setOnInsert: { _id: new ObjectId(), ...user, passwordHash: await hashPassword(password) } },
      { upsert: true },
    );
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { client, db } = await connect(config.mongoUri, config.dbName);
  await seedUsers(collections(db));
  console.log(`Seeded demo users: ${DEMO_USERS.map((u) => u.username).join(', ')}`);
  await client.close();
}
