import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweep } from '../src/server/trash.ts';
import { startWorld, type World } from './helpers.ts';

const DAY = 86_400_000;
let world: World;
let bob: ObjectId, charlie: ObjectId, david: ObjectId;

beforeAll(async () => {
  world = await startWorld();
  [bob, charlie, david] = await Promise.all(['bob', 'charlie', 'david'].map(world.userId)) as
    [ObjectId, ObjectId, ObjectId];
});
afterAll(() => world.stop());

const shared = (filename: string) => world.makeDoc(bob, {
  filename, grants: [{ id: charlie, level: 'edit' }, { id: david, level: 'view' }],
});

describe('trash', () => {
  it('shows grant holders only the name, who deleted it and when', async () => {
    const doc = await shared('tombstone.txt');
    const asBob = await world.as('bob');
    expect((await asBob('delete', `/documents/${doc._id}`)).status).toBe(204);

    for (const name of ['charlie', 'david']) {
      const send = await world.as(name);
      const list = (await send('get', '/documents?q=tombstone')).body;
      const detail = (await send('get', `/documents/${doc._id}`)).body;
      expect(list.items).toHaveLength(1);
      for (const entry of [list.items[0], detail]) {
        expect(Object.keys(entry).sort()).toEqual(
          ['deletedAt', 'deletedByName', 'filename', 'id', 'tombstone', 'trashed']);
        expect(entry.deletedByName).toBe('Bob');
      }
      expect((await send('get', '/documents?view=trash')).body.total).toBe(0);
      expect((await send('get', `/documents/${doc._id}/content`)).status).toBe(403);
    }
    // The owner finds it in the trash area, not in the main list, and can still read it.
    expect((await asBob('get', '/documents?q=tombstone')).body.total).toBe(0);
    expect((await asBob('get', '/documents?q=tombstone&view=trash')).body.total).toBe(1);
    expect((await asBob('get', `/documents/${doc._id}/content`)).text).toBe('hello\n');
  });

  it('restores versions and sharing exactly as they were', async () => {
    const doc = await shared('restore.txt');
    const asBob = await world.as('bob');
    await asBob('post', `/documents/${doc._id}/versions`).attach('file', Buffer.from('two'), 'r.txt');
    const before = (await world.deps.db.documents.findOne({ _id: doc._id }))!;
    await asBob('delete', `/documents/${doc._id}`);
    expect((await asBob('post', `/documents/${doc._id}/restore`)).status).toBe(204);
    const after = (await world.deps.db.documents.findOne({ _id: doc._id }))!;
    expect(after).toEqual({ ...before, linkEpoch: before.linkEpoch + 1 });
    const asCharlie = await world.as('charlie');
    expect((await asCharlie('get', `/documents/${doc._id}/versions/1/content`)).text).toBe('hello\n');
  });

  it('permanent removal deletes the record, every version file and its links', async () => {
    const doc = await shared('purge.txt');
    const asBob = await world.as('bob');
    await asBob('post', `/documents/${doc._id}/versions`).attach('file', Buffer.from('two'), 'p.txt');
    await asBob('post', `/documents/${doc._id}/links`).send({ minutes: 60 });
    const keys = (await world.deps.db.documents.findOne({ _id: doc._id }))!.versions.map((v) => v.storageKey);
    await asBob('delete', `/documents/${doc._id}`);
    expect((await asBob('delete', `/documents/${doc._id}/permanent`)).status).toBe(204);
    expect(await world.deps.db.documents.findOne({ _id: doc._id })).toBeNull();
    expect(await world.deps.db.links.countDocuments({ documentId: doc._id })).toBe(0);
    const files = await world.files();
    for (const key of keys) expect(files).not.toContain(key);
    expect((await asBob('get', `/documents/${doc._id}`)).status).toBe(404);
  });

  it('restore and permanent delete racing: exactly one wins and nothing is left half done', async () => {
    for (let i = 0; i < 5; i += 1) {
      const doc = await world.makeDoc(bob, { trashed: true });
      const asBob = await world.as('bob');
      const results = await Promise.all([
        asBob('post', `/documents/${doc._id}/restore`),
        asBob('delete', `/documents/${doc._id}/permanent`),
      ]);
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      const record = await world.deps.db.documents.findOne({ _id: doc._id });
      const hasFile = (await world.files()).includes(doc.versions[0]!.storageKey);
      expect(hasFile).toBe(record !== null);
    }
  });

  it('is removed automatically after 7 days, and not a moment before', async () => {
    const doc = await shared('ageing.txt');
    await (await world.as('bob'))('delete', `/documents/${doc._id}`);

    world.advance(7 * DAY - 60_000);
    await sweep(world.deps);
    expect(await world.deps.db.documents.findOne({ _id: doc._id })).not.toBeNull();

    world.advance(2 * 60_000);
    // Already gone for every caller before the sweeper has run.
    const asBob = await world.as('bob');
    expect((await asBob('get', `/documents/${doc._id}`)).status).toBe(404);
    expect((await asBob('post', `/documents/${doc._id}/restore`)).status).toBe(404);
    expect((await asBob('get', '/documents?q=ageing&view=trash')).body.total).toBe(0);
    expect((await (await world.as('david'))('get', '/documents?q=ageing')).body.total).toBe(0);

    await sweep(world.deps);
    expect(await world.deps.db.documents.findOne({ _id: doc._id })).toBeNull();
    expect(await world.files()).not.toContain(doc.versions[0]!.storageKey);
  });
});
