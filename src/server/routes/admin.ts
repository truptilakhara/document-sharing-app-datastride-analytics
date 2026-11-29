import { MongoServerError, ObjectId } from 'mongodb';
import { z } from 'zod';
import type { GroupDto } from '../../shared/types.ts';
import { badRequest, conflict, notFound } from '../errors.ts';
import { userDto } from '../present.ts';
import { objectId, route, type Access } from '../route.ts';

const adminOnly = { kind: 'role', roles: ['admin'] } as const satisfies Access;
const roleBody = z.object({ role: z.enum(['admin', 'editor', 'viewer']) });
const groupBody = z.object({ name: z.string().trim().min(1).max(60) });

export const adminRoutes = () => [
  route({
    method: 'get', path: '/admin/users', access: adminOnly,
    async handler({ deps, res }) {
      const users = await deps.db.users.find().sort({ displayName: 1 }).toArray();
      res.json(users.map(userDto));
    },
  }),

  route({
    method: 'patch', path: '/admin/users/:userId/role', access: adminOnly,
    async handler({ deps, req, res, actor }) {
      const userId = objectId(req.params.userId);
      const { role } = roleBody.parse(req.body);
      if (userId.equals(actor.id)) throw badRequest('You cannot change your own role.', 'OWN_ROLE');
      const before = await deps.db.users.findOneAndUpdate({ _id: userId }, { $set: { role } });
      if (!before) throw notFound();
      // Two admins demoting each other at once could otherwise leave nobody in charge.
      if (before.role === 'admin' && !(await deps.db.users.findOne({ role: 'admin' }))) {
        await deps.db.users.updateOne({ _id: userId }, { $set: { role: 'admin' } });
        throw conflict('There must be at least one admin.');
      }
      res.json(userDto({ ...before, role }));
    },
  }),

  route({
    method: 'get', path: '/admin/groups', access: adminOnly,
    async handler({ deps, res }) {
      const [groups, users] = await Promise.all([
        deps.db.groups.find().sort({ nameLower: 1 }).toArray(),
        deps.db.users.find().toArray(),
      ]);
      const body: GroupDto[] = groups.map((g) => ({
        id: g._id.toHexString(), name: g.name,
        members: users.filter((u) => g.memberIds.some((id) => id.equals(u._id))).map(userDto),
      }));
      res.json(body);
    },
  }),

  route({
    method: 'post', path: '/admin/groups', access: adminOnly,
    async handler({ deps, req, res }) {
      const { name } = groupBody.parse(req.body);
      const group = { _id: new ObjectId(), name, nameLower: name.toLowerCase(), memberIds: [], createdAt: deps.now() };
      try {
        await deps.db.groups.insertOne(group);
      } catch (error) {
        if (error instanceof MongoServerError && error.code === 11000) {
          throw conflict('A group with that name already exists.');
        }
        throw error;
      }
      res.status(201).json({ id: group._id.toHexString(), name, members: [] } satisfies GroupDto);
    },
  }),

  route({
    method: 'put', path: '/admin/groups/:groupId/members/:userId', access: adminOnly,
    async handler({ deps, req, res }) {
      const userId = objectId(req.params.userId);
      if (!(await deps.db.users.findOne({ _id: userId }))) throw notFound();
      const result = await deps.db.groups.updateOne(
        { _id: objectId(req.params.groupId) }, { $addToSet: { memberIds: userId } },
      );
      if (!result.matchedCount) throw notFound();
      res.status(204).end();
    },
  }),

  route({
    method: 'delete', path: '/admin/groups/:groupId/members/:userId', access: adminOnly,
    async handler({ deps, req, res }) {
      const result = await deps.db.groups.updateOne(
        { _id: objectId(req.params.groupId) }, { $pull: { memberIds: objectId(req.params.userId) } },
      );
      if (!result.matchedCount) throw notFound();
      res.status(204).end();
    },
  }),
];
