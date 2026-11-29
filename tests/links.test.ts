import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startWorld, type World } from './helpers.ts';

let world: World;
let bob: ObjectId;
beforeAll(async () => {
  world = await startWorld();
  bob = await world.userId('bob');
});
afterAll(() => world.stop());

const open = (token: string, part = '') =>
  request(world.server).get(`/api/public/link${part}`).set('x-share-token', token);

async function linkFor(docId: ObjectId, who = 'bob', minutes = 15) {
  const response = await (await world.as(who))('post', `/documents/${docId}/links`).send({ minutes });
  expect(response.status).toBe(201);
  return { id: response.body.id as string, token: (response.body.path as string).split('#')[1]! };
}

describe('temporary view-only links', () => {
  it('lets a person without an account view that one document and nothing else', async () => {
    const doc = await world.makeDoc(bob);
    const { token } = await linkFor(doc._id);
    const info = await open(token);
    expect(info.status).toBe(200);
    expect(Object.keys(info.body).sort()).toEqual(['expiresAt', 'filename', 'serverTime', 'size', 'type']);
    const content = await open(token, '/content');
    expect(content.text).toBe('hello\n');
    expect(content.headers['content-disposition']).toMatch(/^inline/);
    expect(content.headers['cache-control']).toBe('no-store');

    // The token is not a session: it opens no other endpoint.
    for (const url of ['/api/documents', `/api/documents/${doc._id}`, '/api/auth/me', '/api/directory']) {
      expect((await request(world.server).get(url).set('x-share-token', token)).status).toBe(401);
      expect((await request(world.server).get(url).set('Cookie', `sid=${token}`)).status).toBe(401);
    }
    const write = await request(world.server).delete(`/api/documents/${doc._id}`)
      .set('x-share-token', token).set('x-requested-with', 'workspace');
    expect(write.status).toBe(401);
  });

  it('stores only a hash of the token', async () => {
    const doc = await world.makeDoc(bob);
    const { token } = await linkFor(doc._id);
    expect(JSON.stringify(await world.deps.db.links.find().toArray())).not.toContain(token);
  });

  it('rejects wrong or missing tokens', async () => {
    for (const token of ['', 'nope', 'a'.repeat(500)]) {
      expect((await open(token)).status).toBe(404);
      expect((await open(token, '/content')).status).toBe(404);
    }
  });

  it.each([0, -5, 1.5, 10_081, '60'])('rejects a lifetime of %s minutes', async (minutes) => {
    const doc = await world.makeDoc(bob);
    const send = await world.as('bob');
    expect((await send('post', `/documents/${doc._id}/links`).send({ minutes })).status).toBe(400);
  });

  it('stops working when the time is up', async () => {
    const doc = await world.makeDoc(bob);
    const { token } = await linkFor(doc._id, 'bob', 15);
    world.advance(15 * 60_000 - 5_000);
    expect((await open(token, '/content')).status).toBe(200);
    world.advance(6_000);
    for (const part of ['', '/content']) {
      const response = await open(token, part);
      expect(response.status).toBe(410);
      expect(response.body.error.code).toBe('LINK_EXPIRED');
    }
    expect((await (await world.as('bob'))('get', `/documents/${doc._id}/links`)).body).toEqual([]);
  });

  it('can be listed and ended early', async () => {
    const doc = await world.makeDoc(bob);
    const first = await linkFor(doc._id);
    const second = await linkFor(doc._id);
    const send = await world.as('bob');
    expect((await send('get', `/documents/${doc._id}/links`)).body).toHaveLength(2);
    await send('delete', `/documents/${doc._id}/links/${first.id}`);
    expect((await open(first.token, '/content')).body.error.code).toBe('LINK_ENDED');
    expect((await open(second.token, '/content')).status).toBe(200);
    expect((await send('get', `/documents/${doc._id}/links`)).body).toHaveLength(1);
  });

  it('shows the version that existed when the link was made', async () => {
    const doc = await world.makeDoc(bob);
    const { token } = await linkFor(doc._id);
    await (await world.as('bob'))('post', `/documents/${doc._id}/versions`)
      .attach('file', Buffer.from('later secret'), 'n.txt');
    expect((await open(token, '/content')).text).toBe('hello\n');
  });

  it('dies when the document is trashed and stays dead after restore', async () => {
    const doc = await world.makeDoc(bob);
    const { token } = await linkFor(doc._id);
    const send = await world.as('bob');
    await send('delete', `/documents/${doc._id}`);
    expect((await open(token, '/content')).status).toBe(410);
    await send('post', `/documents/${doc._id}/restore`);
    expect((await open(token, '/content')).status).toBe(410);
    expect((await send('get', `/documents/${doc._id}/links`)).body).toEqual([]);
  });

  it('stops while its creator lacks the right to share it', async () => {
    const doc = await world.makeDoc(bob);
    const { token } = await linkFor(doc._id);
    const asAlice = await world.as('alice');
    await asAlice('patch', `/admin/users/${bob}/role`).send({ role: 'viewer' });
    expect((await open(token, '/content')).status).toBe(410);
    expect((await asAlice('get', `/documents/${doc._id}/links`)).body[0].suspended).toBe(true);
    await asAlice('patch', `/admin/users/${bob}/role`).send({ role: 'editor' });
    expect((await open(token, '/content')).status).toBe(200);
  });
});
