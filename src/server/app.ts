import { existsSync } from 'node:fs';
import path from 'node:path';
import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler } from 'express';
import helmet from 'helmet';
import { z } from 'zod';
import { AppError } from './errors.ts';
import { register, route, type Deps } from './route.ts';
import { adminRoutes } from './routes/admin.ts';
import { authRoutes } from './routes/auth.ts';
import { documentRoutes } from './routes/documents.ts';
import { linkRoutes } from './routes/links.ts';
import { sharingRoutes } from './routes/sharing.ts';

/** The complete API surface. The authorization tests iterate over this list. */
export const allRoutes = () => [
  route({
    method: 'get', path: '/health', access: { kind: 'public' },
    async handler({ res }) {
      res.json({ ok: true });
    },
  }),
  ...authRoutes(),
  ...documentRoutes(),
  ...sharingRoutes(),
  ...linkRoutes(),
  ...adminRoutes(),
];

const handleErrors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) {
    console.error(error);
    res.destroy();
    return;
  }
  if (error instanceof AppError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message } });
  } else if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    res.status(400).json({
      error: { code: 'INVALID_REQUEST', message: `${issue?.path.join('.') || 'request'}: ${issue?.message}` },
    });
  } else if (typeof error?.status === 'number' && error.status < 500) {
    res.status(error.status).json({ error: { code: 'INVALID_REQUEST', message: 'The request could not be read.' } });
  } else {
    console.error(error);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  }
};

export function createApp(deps: Deps, clientDir = path.resolve('dist')) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({
    contentSecurityPolicy: { directives: {
      'worker-src': ["'self'", 'blob:'],
      'img-src': ["'self'", 'data:', 'blob:'],
      'frame-ancestors': ["'none'"],
      'upgrade-insecure-requests': null,
    } },
    strictTransportSecurity: deps.secureCookies,
    referrerPolicy: { policy: 'no-referrer' },
  }));

  const api = express.Router();
  api.use(cookieParser(), express.json({ limit: '20kb' }));
  register(api, deps, allRoutes());
  api.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'Not found.')));
  app.use('/api', api);

  if (existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get('/{*path}', (_req, res) => res.sendFile(path.join(clientDir, 'index.html')));
  }
  app.use(handleErrors);
  return app;
}
