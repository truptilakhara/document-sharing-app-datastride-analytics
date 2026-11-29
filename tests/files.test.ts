/** Upload validation, versions and simultaneous uploads. */
import { readdir, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sweep } from '../src/server/trash.ts';
import { MAX_FILE_BYTES } from '../src/shared/types.ts';
import { startWorld, type World } from './helpers.ts';

let world: World;
beforeAll(async () => { world = await startWorld(); });
afterAll(() => world.stop());

const referencedKeys = async () =>
  (await world.deps.db.documents.find().toArray()).flatMap((d) => d.versions.map((v) => v.storageKey)).sort();

async function expectStorageConsistent() {
  expect((await world.files()).sort()).toEqual(await referencedKeys());
  expect(await world.tmpFiles()).toEqual([]);
}

describe('upload validation', () => {
  const upload = async (content: Buffer, name: string) =>
    (await world.as('bob'))('post', '/documents').attach('file', content, name);

  it.each([
    ['report.pdf', Buffer.from('%PDF-1.7\n%%EOF')],
    ['data.csv', Buffer.from('a,b\n1,2\n')],
    ['readme.TXT', Buffer.from('héllo ✓')],
  ])('accepts %s', async (name, content) => {
    const response = await upload(content, name);
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ filename: name, size: content.length, ownerName: 'Bob', versionCount: 1 });
  });

  it.each([
    ['virus.exe', Buffer.from('MZ'), 415],
    ['page.html', Buffer.from('<script></script>'), 415],
    ['fake.pdf', Buffer.from('<html>not a pdf'), 415],
    ['binary.txt', Buffer.from([0x00, 0x01, 0x02]), 415],
    ['latin.csv', Buffer.from([0x61, 0xff, 0xfe]), 415],
    ['trick.pdf.exe', Buffer.from('%PDF-1.7'), 415],
    ['empty.txt', Buffer.alloc(0), 400],
    ['big.txt', Buffer.alloc(MAX_FILE_BYTES + 1, 'a'), 413],
    [`${'n'.repeat(210)}.txt`, Buffer.from('a'), 400],
  ])('rejects %s', async (name, content, status) => {
    const response = await upload(content, name);
    expect(response.status).toBe(status);
    expect(response.body.error.message.length).toBeGreaterThan(5);
    await expectStorageConsistent();
  });

  it('accepts a file of exactly 5 MB', async () => {
    expect((await upload(Buffer.alloc(MAX_FILE_BYTES, 'a'), 'exact.txt')).status).toBe(201);
  });

  it('rejects a request with no file or with two files', async () => {
    const send = await world.as('bob');
    expect((await send('post', '/documents')).status).toBe(400);
    const two = await send('post', '/documents')
      .attach('file', Buffer.from('a'), 'a.txt').attach('file', Buffer.from('b'), 'b.txt');
    expect(two.status).toBe(400);
    await expectStorageConsistent();
  });

  it('keeps unicode names and strips directory parts', async () => {
    expect((await upload(Buffer.from('a'), 'résumé ₹.txt')).body.filename).toBe('résumé ₹.txt');
    expect((await upload(Buffer.from('a'), '../../evil.txt')).body.filename).toBe('evil.txt');
  });

  it('stores nothing when an unauthorised person uploads', async () => {
    const before = await world.files();
    const send = await world.as('david');
    expect((await send('post', '/documents').attach('file', Buffer.from('a'), 'a.txt')).status).toBe(403);
    expect(await world.files()).toEqual(before);
    expect(await world.tmpFiles()).toEqual([]);
  });
});

describe('versions', () => {
  it('keeps earlier versions downloadable and requires the same type', async () => {
    const send = await world.as('bob');
    const created = (await send('post', '/documents').attach('file', Buffer.from('one'), 'v.txt')).body;
    const url = `/documents/${created.id}/versions`;
    expect((await send('post', url).attach('file', Buffer.from('a,b'), 'v.csv')).status).toBe(409);
    const updated = await send('post', url).attach('file', Buffer.from('second'), '$ownerId.txt');
    expect(updated.status).toBe(201);
    expect(updated.body.filename).toBe('v.txt');
    expect(updated.body.versions.map((v: { n: number; size: number; uploadedByName: string }) =>
      [v.n, v.size, v.uploadedByName])).toEqual([[2, 6, 'Bob'], [1, 3, 'Bob']]);
    // A name that looks like a field path is stored as plain text.
    expect(updated.body.versions[0].originalName).toBe('$ownerId.txt');

    const first = await send('get', `${url}/1/content`);
    expect(first.text).toBe('one');
    expect(first.headers['content-disposition']).toContain('attachment');
    expect(first.headers['x-content-type-options']).toBe('nosniff');
    expect((await send('get', `/documents/${created.id}/content`)).text).toBe('second');
    await expectStorageConsistent();
  });
});

describe('simultaneous uploads', () => {
  it('keeps every upload, numbers them without gaps or duplicates, and leaves no stray file', async () => {
    const bob = await world.userId('bob');
    const doc = await world.makeDoc(bob, { grants: [{ id: await world.userId('charlie'), level: 'edit' }] });
    const people = [await world.as('bob'), await world.as('charlie'), await world.as('alice')];
    const contents = Array.from({ length: 15 }, (_, i) => `upload number ${i} `.repeat(i * 500 + 1));

    const responses = await Promise.all(contents.map((content, i) =>
      people[i % 3]!('post', `/documents/${doc._id}/versions`).attach('file', Buffer.from(content), 'notes.txt')));
    expect(responses.map((r) => r.status)).toEqual(Array(15).fill(201));

    const stored = (await world.deps.db.documents.findOne({ _id: doc._id }))!;
    expect(stored.versions.map((v) => v.n)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    expect(stored.lastVersion).toBe(16);
    expect(stored.size).toBe(stored.versions.at(-1)!.size);

    const downloaded = await Promise.all(stored.versions.slice(1).map(async (v) =>
      (await people[0]!('get', `/documents/${doc._id}/versions/${v.n}/content`)).text));
    expect(downloaded.sort()).toEqual([...contents].sort());
    await expectStorageConsistent();
  });

  it('removes the file when the document is trashed before the upload commits', async () => {
    const bob = await world.userId('bob');
    const doc = await world.makeDoc(bob);
    const send = await world.as('bob');
    // Trash the document at the last possible moment: after both access checks, before the write.
    const { documents } = world.deps.db;
    const original = documents.findOneAndUpdate.bind(documents);
    documents.findOneAndUpdate = (async (...args: Parameters<typeof original>) => {
      await documents.updateOne({ _id: doc._id }, {
        $set: { deletedAt: new Date(), deletedBy: bob, purgeAt: new Date(Date.now() + 86_400_000) },
      });
      return original(...args);
    }) as typeof documents.findOneAndUpdate;
    try {
      const response = await send('post', `/documents/${doc._id}/versions`).attach('file', Buffer.from('x'), 'a.txt');
      expect(response.status).toBe(409);
    } finally {
      documents.findOneAndUpdate = original as typeof documents.findOneAndUpdate;
    }
    await expectStorageConsistent();
  });

  it('the sweeper removes old unreferenced files and keeps recent and referenced ones', async () => {
    const dir = path.dirname(world.deps.storage.tmpDir);
    const [oldOrphan, newOrphan] = [randomUUID(), randomUUID()];
    for (const key of [oldOrphan, newOrphan]) await writeFile(path.join(dir, 'files', key), 'orphan');
    const past = new Date(Date.now() - 2 * 3_600_000);
    const referenced = await referencedKeys();
    for (const key of [oldOrphan, ...referenced]) await utimes(path.join(dir, 'files', key), past, past);

    expect((await sweep(world.deps)).orphans).toBe(1);
    expect((await readdir(path.join(dir, 'files'))).sort()).toEqual([...referenced, newOrphan].sort());
  });

  it('deletes nothing when the storage folder belongs to a different database', async () => {
    await sweep(world.deps);
    await world.deps.db.meta.updateOne({ _id: 'storage-id' }, { $set: { value: 'another-database' } });
    const orphan = randomUUID();
    const file = path.join(path.dirname(world.deps.storage.tmpDir), 'files', orphan);
    await writeFile(file, 'keep me');
    const past = new Date(Date.now() - 2 * 3_600_000);
    await utimes(file, past, past);
    expect((await sweep(world.deps)).orphans).toBe(0);
    expect(await world.files()).toContain(orphan);
  });
});
