/**
 * Every API route x every kind of person. A route that exists but is missing here fails the suite.
 */
import { ObjectId } from 'mongodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allRoutes } from '../src/server/app.ts';
import { hashToken } from '../src/server/auth.ts';
import type { DocumentRecord } from '../src/server/db.ts';
import { startWorld, type Method, type World } from './helpers.ts';

const PERSONAS = [
  'anonymous', 'admin', 'owner', 'editGrant', 'viewGrant', 'groupEdit', 'groupView', 'otherEditor',
  'viewerShared', 'viewerStranger', 'viewerForcedEdit', 'demotedOwner',
] as const;
type Persona = (typeof PERSONAS)[number];

const USERNAME: Record<Persona, string | null> = {
  anonymous: null, admin: 'alice', owner: 'bob', editGrant: 'erin', viewGrant: 'frank', groupEdit: 'gina',
  groupView: 'hank', otherEditor: 'charlie', viewerShared: 'david', viewerStranger: 'ivy',
  viewerForcedEdit: 'jude', demotedOwner: 'kate',
};

/** Expected status per persona, in the order of PERSONAS above. */
type Row = [number, number, number, number, number, number, number, number, number, number, number, number];
//                          anon adm  own  eGr  vGr  gEd  gVw  oEd  vSh  vSt  vFE  dOwn
const READ: Row =          [401, 200, 200, 200, 200, 200, 200, 404, 200, 404, 200, 200];
const UPLOAD: Row =        [401, 201, 201, 201, 403, 201, 403, 404, 403, 404, 403, 403];
const manage = (ok: number): Row => [401, ok, ok, 403, 403, 403, 403, 404, 403, 404, 403, 403];
const TRASH_READ: Row =    [401, 200, 200, 403, 403, 403, 403, 404, 403, 404, 403, 200];
const TRASH_UPLOAD: Row =  [401, 409, 409, 409, 403, 409, 403, 404, 403, 404, 403, 403];

interface Case { route: string; trashed?: boolean; expect: Row; body?: () => object; file?: boolean }

let world: World;
const ids = {} as Record<string, ObjectId>;
let editors: ObjectId;
let viewersGroup: ObjectId;

beforeAll(async () => {
  world = await startWorld();
  for (const name of ['alice', 'bob', 'charlie', 'david']) ids[name] = await world.userId(name);
  for (const name of ['erin', 'frank', 'gina', 'hank', 'target']) ids[name] = await world.addUser(name, 'editor');
  for (const name of ['ivy', 'jude', 'kate']) ids[name] = await world.addUser(name, 'viewer');
  editors = new ObjectId();
  viewersGroup = new ObjectId();
  await world.deps.db.groups.insertMany([
    { _id: editors, name: 'Edit team', nameLower: 'edit team', memberIds: [ids.gina!], createdAt: new Date() },
    { _id: viewersGroup, name: 'View team', nameLower: 'view team', memberIds: [ids.hank!], createdAt: new Date() },
  ]);
});
afterAll(() => world.stop());

/** A fresh document for each cell, so one persona's success cannot affect the next. */
async function fixture(persona: Persona, trashed: boolean) {
  const doc = await world.makeDoc(persona === 'demotedOwner' ? ids.kate! : ids.bob!, {
    trashed,
    grants: [
      { id: ids.erin!, level: 'edit' }, { id: ids.frank!, level: 'view' },
      { id: editors, level: 'edit', type: 'group' }, { id: viewersGroup, level: 'view', type: 'group' },
      { id: ids.david!, level: 'view' },
      // The API refuses this grant; planting it proves the role still caps it.
      { id: ids.jude!, level: 'edit' },
      { id: ids.target!, level: 'view' },
    ],
  });
  const linkId = new ObjectId();
  await world.deps.db.links.insertOne({
    _id: linkId, tokenHash: hashToken(linkId.toHexString()), documentId: doc._id, versionN: 1, linkEpoch: 0,
    createdBy: ids.alice!, createdAt: new Date(), expiresAt: new Date(Date.now() + 3_600_000), revokedAt: null,
  });
  return { doc, linkId };
}

const fill = (path: string, doc: DocumentRecord, linkId: ObjectId) => path
  .replace(':id', doc._id.toHexString()).replace(':n', '1').replace(':linkId', linkId.toHexString())
  .replace(':principalType', 'user').replace(':principalId', ids.target!.toHexString());

const DOCUMENT_CASES: Case[] = [
  { route: 'get /documents/:id', expect: READ },
  { route: 'get /documents/:id/content', expect: READ },
  { route: 'get /documents/:id/versions/:n/content', expect: READ },
  { route: 'post /documents/:id/versions', expect: UPLOAD, file: true },
  { route: 'delete /documents/:id', expect: manage(204) },
  { route: 'post /documents/:id/restore', expect: manage(409) },
  { route: 'delete /documents/:id/permanent', expect: manage(409) },
  {
    route: 'put /documents/:id/grants', expect: manage(204),
    body: () => ({ principalType: 'user', principalId: ids.target!.toHexString(), level: 'view' }),
  },
  { route: 'delete /documents/:id/grants/:principalType/:principalId', expect: manage(204) },
  { route: 'get /documents/:id/links', expect: manage(200) },
  { route: 'post /documents/:id/links', expect: manage(201), body: () => ({ minutes: 15 }) },
  { route: 'delete /documents/:id/links/:linkId', expect: manage(204) },
  // The same routes against a document that is in the trash.
  // Grant holders get 200 here, but only the tombstone (checked in trash.test.ts).
  { route: 'get /documents/:id', trashed: true, expect: READ },
  { route: 'get /documents/:id/content', trashed: true, expect: TRASH_READ },
  { route: 'get /documents/:id/versions/:n/content', trashed: true, expect: TRASH_READ },
  { route: 'post /documents/:id/versions', trashed: true, expect: TRASH_UPLOAD, file: true },
  { route: 'delete /documents/:id', trashed: true, expect: manage(409) },
  { route: 'post /documents/:id/restore', trashed: true, expect: manage(204) },
  { route: 'delete /documents/:id/permanent', trashed: true, expect: manage(204) },
  {
    route: 'put /documents/:id/grants', trashed: true, expect: manage(409),
    body: () => ({ principalType: 'user', principalId: ids.target!.toHexString(), level: 'view' }),
  },
  { route: 'delete /documents/:id/grants/:principalType/:principalId', trashed: true, expect: manage(409) },
  { route: 'get /documents/:id/links', trashed: true, expect: manage(409) },
  { route: 'post /documents/:id/links', trashed: true, expect: manage(409), body: () => ({ minutes: 15 }) },
  { route: 'delete /documents/:id/links/:linkId', trashed: true, expect: manage(409) },
];

describe('document routes', () => {
  for (const testCase of DOCUMENT_CASES) {
    const [method, path] = testCase.route.split(' ') as [Method, string];
    describe(`${testCase.route}${testCase.trashed ? ' (trashed)' : ''}`, () => {
      it.each(PERSONAS.map((p, i) => [p, testCase.expect[i]!] as const))('%s -> %i', async (persona, status) => {
        const { doc, linkId } = await fixture(persona, !!testCase.trashed);
        const send = await world.as(USERNAME[persona]);
        let pending = send(method, fill(path, doc, linkId));
        if (testCase.body) pending = pending.send(testCase.body());
        if (testCase.file) pending = pending.attach('file', Buffer.from('v2\n'), 'notes.txt');
        const response = await pending;
        expect(response.status, JSON.stringify(response.body)).toBe(status);

        // A refused request must change nothing.
        if (status >= 400) {
          const after = await world.deps.db.documents.findOne({ _id: doc._id });
          expect(after).toEqual(doc);
          const link = await world.deps.db.links.findOne({ _id: linkId });
          expect(link?.revokedAt).toBeNull();
          expect(await world.deps.db.links.countDocuments({ documentId: doc._id })).toBe(1);
        }
      });
    });
  }
});

/** Routes that depend only on being signed in or on role: [anonymous, admin, editor, viewer]. */
const ROLE_CASES: { route: string; expect: [number, number, number, number]; body?: object; file?: boolean }[] = [
  { route: 'get /auth/me', expect: [401, 200, 200, 200] },
  { route: 'post /auth/logout', expect: [401, 204, 204, 204] },
  { route: 'get /documents', expect: [401, 200, 200, 200] },
  { route: 'post /documents', expect: [401, 201, 201, 403], file: true },
  { route: 'get /directory', expect: [401, 200, 200, 403] },
  { route: 'get /admin/users', expect: [401, 200, 403, 403] },
  { route: 'patch /admin/users/:userId/role', expect: [401, 200, 403, 403], body: { role: 'editor' } },
  { route: 'get /admin/groups', expect: [401, 200, 403, 403] },
  { route: 'post /admin/groups', expect: [401, 201, 403, 403], body: { name: 'Fresh group' } },
  { route: 'put /admin/groups/:groupId/members/:userId', expect: [401, 204, 403, 403] },
  { route: 'delete /admin/groups/:groupId/members/:userId', expect: [401, 204, 403, 403] },
];

describe('role-gated routes', () => {
  for (const testCase of ROLE_CASES) {
    const [method, path] = testCase.route.split(' ') as [Method, string];
    it.each([[null, 0], ['alice', 1], ['charlie', 2], ['david', 3]] as const)(
      `${testCase.route} as %s`, async (username, column) => {
        const send = await world.as(username);
        const url = path.replace(':userId', ids.target!.toHexString()).replace(':groupId', editors.toHexString());
        let pending = send(method, url);
        if (testCase.body) pending = pending.send(testCase.body);
        if (testCase.file) pending = pending.attach('file', Buffer.from('a,b\n'), 'data.csv');
        const response = await pending;
        expect(response.status, JSON.stringify(response.body)).toBe(testCase.expect[column]);
      });
  }
});

/** Anonymous by design; behaviour is covered in links.test.ts and security.test.ts. */
const PUBLIC_ROUTES = ['get /health', 'post /auth/login', 'get /public/link', 'get /public/link/content'];

describe('coverage', () => {
  it('has an expectation for every route the server registers', () => {
    const declared = allRoutes().map((r) => `${r.method} ${r.path}`).sort();
    const covered = [...new Set([
      ...DOCUMENT_CASES.map((c) => c.route), ...ROLE_CASES.map((c) => c.route), ...PUBLIC_ROUTES,
    ])].sort();
    expect(covered).toEqual(declared);
  });

  it('only the listed routes are open to anonymous callers', () => {
    const open = allRoutes().filter((r) => r.access.kind === 'public').map((r) => `${r.method} ${r.path}`);
    expect(open.sort()).toEqual([...PUBLIC_ROUTES].sort());
  });
});
