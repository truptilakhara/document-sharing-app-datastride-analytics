/** Guessing identifiers, hiding documents, sharing rules, role changes, groups and sign-in. */
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentsViewFilter, trashViewFilter } from '../src/server/access.ts';
import { actorFor } from '../src/server/auth.ts';
import { decide } from '../src/server/policy.ts';
import { startWorld, type World } from './helpers.ts';

let world: World;
let bob: ObjectId, charlie: ObjectId, david: ObjectId, alice: ObjectId;

beforeAll(async () => {
  world = await startWorld();
  [alice, bob, charlie, david] = await Promise.all(['alice', 'bob', 'charlie', 'david'].map(world.userId)) as
    [ObjectId, ObjectId, ObjectId, ObjectId];
});
afterAll(() => world.stop());

describe('reaching other people\'s documents by guessing identifiers', () => {
  it('answers identically for someone else\'s id, an unused id and a malformed id', async () => {
    const secret = await world.makeDoc(bob, { filename: 'bob-secret.txt' });
    const send = await world.as('charlie');
    const attempts = [secret._id.toHexString(), new ObjectId().toHexString(), 'abc', '../../etc/passwd', 'aaaaaaaaaaaa'];
    for (const suffix of ['', '/content', '/versions/1/content', '/links']) {
      const bodies = [];
      for (const id of attempts) {
        const response = await send('get', `/documents/${encodeURIComponent(id)}${suffix}`);
        expect(response.status).toBe(404);
        bodies.push(JSON.stringify(response.body));
      }
      expect(new Set(bodies).size).toBe(1);
    }
  });

  it('cannot reach another document\'s link through a document you do manage', async () => {
    const theirs = await world.makeDoc(bob);
    const mine = await world.makeDoc(charlie);
    const asBob = await world.as('bob');
    const link = (await asBob('post', `/documents/${theirs._id}/links`).send({ minutes: 60 })).body;
    const asCharlie = await world.as('charlie');
    expect((await asCharlie('delete', `/documents/${mine._id}/links/${link.id}`)).status).toBe(404);
    expect((await asBob('get', `/documents/${theirs._id}/links`)).body).toHaveLength(1);
  });

  it('does not serve version numbers that are not part of the document', async () => {
    const mine = await world.makeDoc(charlie);
    const send = await world.as('charlie');
    for (const n of ['2', '0', '-1', '1.5', 'abc']) {
      expect((await send('get', `/documents/${mine._id}/versions/${n}/content`)).status).toBe(404);
    }
  });

  it('hides unshared documents from lists, search, type filter and totals', async () => {
    await world.makeDoc(bob, { filename: 'zebra-salaries.txt' });
    const shared = await world.makeDoc(bob, { filename: 'zebra-public.txt', grants: [{ id: david, level: 'view' }] });
    const send = await world.as('david');
    for (const query of ['?q=zebra', '?q=zebra&type=txt', '?q=zebra&view=trash', '?q=salaries']) {
      const { body } = await send('get', `/documents${query}`);
      expect(JSON.stringify(body)).not.toContain('salaries');
    }
    const found = (await send('get', '/documents?q=zebra')).body;
    expect(found.total).toBe(1);
    expect(found.items[0].id).toBe(shared._id.toHexString());
    // Who else has access is not disclosed to a grant holder.
    expect((await send('get', `/documents/${shared._id}`)).body.grants).toBeNull();
  });

  it('treats search text literally, not as a regular expression', async () => {
    await world.makeDoc(charlie, { filename: 'plain.txt' });
    const send = await world.as('charlie');
    expect((await send('get', '/documents?q=.*')).body.total).toBe(0);
    expect((await send('get', `/documents?q=${encodeURIComponent('(a+)+$')}`)).status).toBe(200);
    expect((await send('get', '/documents?q[$ne]=x')).status).toBeLessThan(500);
  });

  it('the database list filters agree with the policy for every stored document', async () => {
    await world.makeDoc(bob, { trashed: true, grants: [{ id: charlie, level: 'edit' }] });
    await world.makeDoc(david, { trashed: true });
    const now = world.deps.now();
    const all = await world.deps.db.documents.find().toArray();
    for (const user of await world.deps.db.users.find().toArray()) {
      const actor = await actorFor(world.deps.db, user);
      const listed = [
        ...await world.deps.db.documents.find(documentsViewFilter(actor, now)).toArray(),
        ...await world.deps.db.documents.find(trashViewFilter(actor, now)).toArray(),
      ].map((d) => d._id.toHexString());
      const allowed = all.filter((d) => decide(actor, d, 'see', now) === 'allow').map((d) => d._id.toHexString());
      expect([...new Set(listed)].sort(), user.username).toEqual(allowed.sort());
    }
  });
});

describe('sharing rules', () => {
  const grant = (id: ObjectId, level: string, principalType = 'user') =>
    ({ principalType, principalId: id.toHexString(), level });

  it('lets an editor owner give view access only', async () => {
    const doc = await world.makeDoc(bob);
    const send = await world.as('bob');
    expect((await send('put', `/documents/${doc._id}/grants`).send(grant(charlie, 'edit'))).status).toBe(403);
    expect((await send('put', `/documents/${doc._id}/grants`).send(grant(charlie, 'view'))).status).toBe(204);
  });

  it('never gives a viewer edit access, even when an admin asks', async () => {
    const doc = await world.makeDoc(bob);
    const send = await world.as('alice');
    const response = await send('put', `/documents/${doc._id}/grants`).send(grant(david, 'edit'));
    expect(response.status).toBe(403);
    expect(response.body.error.message).toMatch(/viewers/i);
  });

  it('replaces an earlier grant instead of stacking them, and rejects unknown targets', async () => {
    const doc = await world.makeDoc(bob);
    const send = await world.as('alice');
    await send('put', `/documents/${doc._id}/grants`).send(grant(charlie, 'view'));
    await send('put', `/documents/${doc._id}/grants`).send(grant(charlie, 'edit'));
    const stored = await world.deps.db.documents.findOne({ _id: doc._id });
    expect(stored?.grants.map((g) => g.level)).toEqual(['edit']);
    expect((await send('put', `/documents/${doc._id}/grants`).send(grant(new ObjectId(), 'view'))).status).toBe(400);
    expect((await send('put', `/documents/${doc._id}/grants`).send(grant(bob, 'view'))).status).toBe(400);
    expect((await send('put', `/documents/${doc._id}/grants`).send(grant(charlie, 'owner'))).status).toBe(400);
  });

  it('revoking access makes the document disappear at once', async () => {
    const doc = await world.makeDoc(bob, { grants: [{ id: charlie, level: 'view' }] });
    const asCharlie = await world.as('charlie');
    expect((await asCharlie('get', `/documents/${doc._id}/content`)).status).toBe(200);
    const asBob = await world.as('bob');
    await asBob('delete', `/documents/${doc._id}/grants/user/${charlie}`);
    expect((await asCharlie('get', `/documents/${doc._id}/content`)).status).toBe(404);
  });
});

describe('role changes apply to existing sessions', () => {
  it('demotion and promotion take effect on the very next request', async () => {
    const doc = await world.makeDoc(bob);
    const asBob = await world.as('bob');
    const asDavid = await world.as('david');
    const asAlice = await world.as('alice');
    const upload = (send: typeof asBob) => send('post', '/documents').attach('file', Buffer.from('x\n'), 'x.txt');

    expect((await upload(asBob)).status).toBe(201);
    expect((await upload(asDavid)).status).toBe(403);

    await asAlice('patch', `/admin/users/${bob}/role`).send({ role: 'viewer' });
    await asAlice('patch', `/admin/users/${david}/role`).send({ role: 'editor' });

    expect((await upload(asBob)).status).toBe(403);
    expect((await asBob('delete', `/documents/${doc._id}`)).status).toBe(403);
    expect((await asBob('get', `/documents/${doc._id}/content`)).status).toBe(200);
    expect((await asBob('get', '/auth/me')).body.role).toBe('viewer');
    expect((await upload(asDavid)).status).toBe(201);

    await asAlice('patch', `/admin/users/${bob}/role`).send({ role: 'editor' });
    await asAlice('patch', `/admin/users/${david}/role`).send({ role: 'viewer' });
    expect((await upload(asBob)).status).toBe(201);
    expect((await upload(asDavid)).status).toBe(403);
  });

  it('a demoted admin loses oversight immediately', async () => {
    await world.addUser('second-admin', 'admin');
    const second = await world.as('second-admin');
    const doc = await world.makeDoc(charlie);
    expect((await second('get', `/documents/${doc._id}`)).status).toBe(200);
    const asAlice = await world.as('alice');
    await asAlice('patch', `/admin/users/${await world.userId('second-admin')}/role`).send({ role: 'editor' });
    expect((await second('get', `/documents/${doc._id}`)).status).toBe(404);
    expect((await second('get', '/admin/users')).status).toBe(403);
  });

  it('an admin cannot change their own role', async () => {
    const send = await world.as('alice');
    expect((await send('patch', `/admin/users/${alice}/role`).send({ role: 'viewer' })).status).toBe(400);
  });

  it('rejects an unknown role', async () => {
    const send = await world.as('alice');
    expect((await send('patch', `/admin/users/${charlie}/role`).send({ role: 'root' })).status).toBe(400);
  });
});

describe('groups', () => {
  it('combines grants, caps them by role, and removal ends access straight away', async () => {
    const asAlice = await world.as('alice');
    const group = (await asAlice('post', '/admin/groups').send({ name: 'Finance' })).body;
    expect((await asAlice('post', '/admin/groups').send({ name: 'finance' })).status).toBe(409);
    for (const member of [charlie, david]) await asAlice('put', `/admin/groups/${group.id}/members/${member}`);

    const doc = await world.makeDoc(bob, {
      filename: 'group-ledger.txt', grants: [{ id: charlie, level: 'view' }],
    });
    await asAlice('put', `/documents/${doc._id}/grants`)
      .send({ principalType: 'group', principalId: group.id, level: 'edit' });

    const asCharlie = await world.as('charlie');
    const asDavid = await world.as('david');
    const addVersion = (send: typeof asCharlie) =>
      send('post', `/documents/${doc._id}/versions`).attach('file', Buffer.from('n\n'), 'n.txt');

    // Direct view + group edit = edit. The viewer in the same group stays view-only.
    expect((await addVersion(asCharlie)).status).toBe(201);
    expect((await addVersion(asDavid)).status).toBe(403);
    expect((await asDavid('get', `/documents/${doc._id}/content`)).status).toBe(200);

    for (const member of [charlie, david]) await asAlice('delete', `/admin/groups/${group.id}/members/${member}`);

    // Charlie keeps the direct view grant; David has nothing left.
    expect((await addVersion(asCharlie)).status).toBe(403);
    expect((await asCharlie('get', `/documents/${doc._id}`)).status).toBe(200);
    expect((await asDavid('get', `/documents/${doc._id}`)).status).toBe(404);
    expect((await asDavid('get', '/documents?q=group-ledger')).body.total).toBe(0);
  });
});

describe('sign-in and request protection', () => {
  const login = (username: string, password: string) =>
    request(world.server).post('/api/auth/login').set('x-requested-with', 'workspace').send({ username, password });

  it('signs in with a demo account using a hardened cookie, and logout kills the session', async () => {
    const response = await login('Bob', 'bob-demo-123');
    expect(response.status).toBe(200);
    expect(response.body).not.toHaveProperty('passwordHash');
    const cookie = response.headers['set-cookie']![0]!;
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Strict/);
    const me = () => request(world.server).get('/api/auth/me').set('Cookie', cookie.split(';')[0]!);
    expect((await me()).status).toBe(200);
    await request(world.server).post('/api/auth/logout').set('Cookie', cookie.split(';')[0]!)
      .set('x-requested-with', 'workspace');
    expect((await me()).status).toBe(401);
  });

  it('rejects state-changing requests without the anti-CSRF header', async () => {
    const send = await world.as('bob');
    const doc = await world.makeDoc(bob);
    const response = await send('delete', `/documents/${doc._id}`).unset('x-requested-with');
    expect(response.status).toBe(403);
    expect((await world.deps.db.documents.findOne({ _id: doc._id }))?.deletedAt).toBeNull();
  });

  it('rejects operator injection in the login body', async () => {
    const response = await request(world.server).post('/api/auth/login').set('x-requested-with', 'workspace')
      .send({ username: { $ne: null }, password: 'x' });
    expect(response.status).toBe(400);
  });

  it('expires sessions', async () => {
    const send = await world.as('bob');
    world.advance(9 * 3_600_000);
    expect((await send('get', '/auth/me')).status).toBe(401);
  });

  it('throttles repeated wrong passwords', async () => {
    for (let i = 0; i < 10; i += 1) expect((await login('charlie', 'wrong')).status).toBe(401);
    expect((await login('charlie', 'charlie-demo-123')).status).toBe(429);
  });
});
