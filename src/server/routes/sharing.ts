import { z } from 'zod';
import type { DirectoryDto } from '../../shared/types.ts';
import { badRequest, conflict, forbidden } from '../errors.ts';
import { grantRefusal } from '../policy.ts';
import { objectId, route } from '../route.ts';

const MAX_GRANTS = 200;

const grantBody = z.object({
  principalType: z.enum(['user', 'group']),
  principalId: z.string().regex(/^[a-f0-9]{24}$/i),
  level: z.enum(['view', 'edit']),
});

export const sharingRoutes = () => [
  /** Names only, for the share picker. Viewers never share, so they get nothing. */
  route({
    method: 'get', path: '/directory', access: { kind: 'role', roles: ['admin', 'editor'] },
    async handler({ deps, res }) {
      const [users, groups] = await Promise.all([
        deps.db.users.find().sort({ displayName: 1 }).toArray(),
        deps.db.groups.find().sort({ nameLower: 1 }).toArray(),
      ]);
      const body: DirectoryDto = {
        users: users.map((u) => ({ id: u._id.toHexString(), displayName: u.displayName, role: u.role })),
        groups: groups.map((g) => ({ id: g._id.toHexString(), name: g.name })),
      };
      res.json(body);
    },
  }),

  route({
    method: 'put', path: '/documents/:id/grants', access: { kind: 'document', action: 'share' },
    async handler({ deps, req, res, actor, doc }) {
      const { principalType, level, ...body } = grantBody.parse(req.body);
      const principalId = objectId(body.principalId);

      let targetRole;
      if (principalType === 'user') {
        const target = await deps.db.users.findOne({ _id: principalId });
        if (!target) throw badRequest('That user does not exist.');
        if (doc.ownerId.equals(principalId)) throw badRequest('The owner already has access.');
        targetRole = target.role;
      } else {
        if (!(await deps.db.groups.findOne({ _id: principalId }))) throw badRequest('That group does not exist.');
        targetRole = 'group' as const;
      }
      const refusal = grantRefusal(actor, level, targetRole);
      if (refusal) throw forbidden(refusal);

      const exists = doc.grants.some((g) => g.principalType === principalType && g.principalId.equals(principalId));
      if (!exists && doc.grants.length >= MAX_GRANTS) throw conflict('This document has too many shares.');

      const grant = { principalType, principalId, level, grantedBy: actor.id, grantedAt: deps.now() };
      // Replace-or-add in one write, so simultaneous requests cannot create duplicates.
      const result = await deps.db.documents.updateOne({ _id: doc._id, deletedAt: null }, [
        { $set: { grants: { $concatArrays: [
          { $filter: { input: '$grants', cond: { $not: [{ $and: [
            { $eq: ['$$this.principalType', principalType] },
            { $eq: ['$$this.principalId', principalId] },
          ] }] } } },
          [{ $literal: grant }],
        ] } } },
      ]);
      if (!result.matchedCount) throw conflict('This document is in the trash.', 'WRONG_STATE');
      res.status(204).end();
    },
  }),

  route({
    method: 'delete', path: '/documents/:id/grants/:principalType/:principalId',
    access: { kind: 'document', action: 'share' },
    async handler({ deps, req, res, doc }) {
      const principalType = z.enum(['user', 'group']).parse(req.params.principalType);
      const principalId = objectId(req.params.principalId);
      const result = await deps.db.documents.updateOne(
        { _id: doc._id, deletedAt: null },
        { $pull: { grants: { principalType, principalId } } },
      );
      if (!result.matchedCount) throw conflict('This document is in the trash.', 'WRONG_STATE');
      res.status(204).end();
    },
  }),
];
