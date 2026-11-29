import { createApp } from './app.ts';
import { config } from './config.ts';
import { collections, connect } from './db.ts';
import type { Deps } from './route.ts';
import { seedUsers } from './seed.ts';
import { createStorage } from './storage.ts';
import { sweep } from './trash.ts';

const { client, db } = await connect(config.mongoUri, config.dbName);
const storage = createStorage(config.storageDir);
await storage.init();
const deps: Deps = { db: collections(db), storage, now: () => new Date(), secureCookies: config.secureCookies };

// Only the development script passes this: public demo passwords must never appear by surprise.
if (process.argv.includes('--seed-demo')) {
  await seedUsers(deps.db);
  console.log('Demo accounts are ready (existing accounts were left unchanged). See the README.');
}

const runSweep =() => sweep(deps).catch((error) => console.error('Sweep failed', error));
void runSweep();
const timer = setInterval(runSweep, 60_000);

const server = createApp(deps).listen(config.port, config.host, (error) => {
  if (error) throw error;
  console.log(`Workspace API listening on http://localhost:${config.port}`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    server.close(() => void client.close().then(() => process.exit(0)));
    server.closeIdleConnections();
  });
}
