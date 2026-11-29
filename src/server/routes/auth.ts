import { z } from 'zod';
import {
  createLoginThrottle, createSession, hashPassword, hashToken, SESSION_COOKIE, SESSION_MS, verifyPassword,
} from '../auth.ts';
import { AppError } from '../errors.ts';
import { userDto } from '../present.ts';
import { route } from '../route.ts';

const credentials = z.object({ username: z.string().min(1).max(50), password: z.string().min(1).max(200) });

export function authRoutes() {
  const throttle = createLoginThrottle();
  // Compared against when the user is unknown, so timing does not reveal which usernames exist.
  const decoy = hashPassword('decoy-password');

  return [
    route({
      method: 'post', path: '/auth/login', access: { kind: 'public' },
      async handler({ deps, req, res }) {
        const { username, password } = credentials.parse(req.body);
        const name = username.trim().toLowerCase();
        const key = `${req.ip}:${name}`;
        if (throttle.blocked(key, deps.now())) {
          throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again in a few minutes.');
        }
        const user = await deps.db.users.findOne({ username: name });
        const valid = await verifyPassword(password, user?.passwordHash ?? (await decoy));
        if (!user || !valid) {
          throttle.fail(key, deps.now());
          throw new AppError(401, 'BAD_CREDENTIALS', 'Wrong username or password.');
        }
        throttle.clear(key);
        const token = await createSession(deps.db, user._id, deps.now());
        res.cookie(SESSION_COOKIE, token, {
          httpOnly: true, sameSite: 'strict', secure: deps.secureCookies, maxAge: SESSION_MS, path: '/',
        });
        res.json(userDto(user));
      },
    }),
    route({
      method: 'post', path: '/auth/logout', access: { kind: 'signedIn' },
      async handler({ deps, req, res }) {
        await deps.db.sessions.deleteOne({ _id: hashToken(req.cookies[SESSION_COOKIE]) });
        res.clearCookie(SESSION_COOKIE, { path: '/' }).status(204).end();
      },
    }),
    route({
      method: 'get', path: '/auth/me', access: { kind: 'signedIn' },
      async handler({ res, user }) {
        res.json(userDto(user));
      },
    }),
  ];
}
