/**
 * The only way to add an API endpoint. `access` is mandatory, and authentication, document
 * loading and the policy check all happen here, before a handler runs.
 */
import type { Request, Response, Router } from 'express';
import { ObjectId } from 'mongodb';
import type { DocAction, Role } from '../shared/types.ts';
import { resolveSession, SESSION_COOKIE } from './auth.ts';
import type { Collections, DocumentRecord, UserRecord } from './db.ts';
import { AppError, conflict, forbidden, notFound, unauthorized } from './errors.ts';
import { decide, type Actor } from './policy.ts';
import type { Storage } from './storage.ts';
import { receiveFile, validateUpload, type ValidUpload } from './upload.ts';

export interface Deps { db: Collections; storage: Storage; now: () => Date; secureCookies: boolean }

export type Access =
  | { kind: 'public' }
  | { kind: 'signedIn' }
  | { kind: 'role'; roles: Role[] }
  | { kind: 'document'; action: DocAction };

export interface Context<A extends Access> {
  deps: Deps;
  req: Request;
  res: Response;
  user: A extends { kind: 'public' } ? undefined : UserRecord;
  actor: A extends { kind: 'public' } ? undefined : Actor;
  doc: A extends { kind: 'document' } ? DocumentRecord : undefined;
  file: ValidUpload | undefined;
}

export interface RouteDefinition<A extends Access = Access> {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  access: A;
  /** Accept one multipart file. Access is checked before and again after the body arrives. */
  upload?: boolean;
  handler: (context: Context<A>) => Promise<void>;
}

export const route = <const A extends Access>(definition: RouteDefinition<A>) =>
  definition as unknown as RouteDefinition;

export const objectId = (value: unknown): ObjectId => {
  if (typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value)) throw notFound();
  return new ObjectId(value);
};

async function authorize(deps: Deps, access: Access, req: Request) {
  if (access.kind === 'public') return { user: undefined, actor: undefined, doc: undefined };
  const session = await resolveSession(deps.db, req.cookies?.[SESSION_COOKIE], deps.now());
  if (!session) throw unauthorized();
  if (access.kind === 'role' && !access.roles.includes(session.actor.role)) throw forbidden();
  if (access.kind !== 'document') return { ...session, doc: undefined };

  const doc = await deps.db.documents.findOne({ _id: objectId(req.params.id) });
  if (!doc) throw notFound();
  const decision = decide(session.actor, doc, access.action, deps.now());
  if (decision === 'not_found') throw notFound();
  if (decision === 'forbidden') throw forbidden();
  if (decision === 'wrong_state') {
    throw conflict(
      doc.deletedAt ? 'This document is in the trash.' : 'This document is not in the trash.',
      'WRONG_STATE',
    );
  }
  return { ...session, doc };
}

export function register(router: Router, deps: Deps, definitions: RouteDefinition[]) {
  for (const definition of definitions) {
    router[definition.method](definition.path, async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      // Browsers cannot add a custom header cross-site without a CORS preflight, which we never allow.
      if (definition.method !== 'get' && req.get('x-requested-with') !== 'workspace') {
        throw new AppError(403, 'CSRF', 'Missing request header.');
      }
      let authorized = await authorize(deps, definition.access, req);
      let file: ValidUpload | undefined;
      try {
        if (definition.upload) {
          await receiveFile(deps.storage.tmpDir, req, res);
          authorized = await authorize(deps, definition.access, req);
          file = await validateUpload(req.file);
        }
        await definition.handler({ deps, req, res, ...authorized, file } as unknown as Context<Access>);
      } finally {
        // A successful handler has already moved the file; anything left here is rejected input.
        // After a multer error req.file can exist without a path (multer cleans up its own files).
        if (req.file?.path) await deps.storage.removeTmp(req.file.path);
      }
    });
  }
}
