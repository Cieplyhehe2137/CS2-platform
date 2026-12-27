import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import type { ErrorRequestHandler, Express } from 'express';
import type { ApiError, Session } from '../shared/api.ts';
import { adminRouter, banOf } from './admin.ts';
import { authRouter, currentUser } from './auth.ts';
import { compressJson } from './compress.ts';
import type { Config } from './config.ts';
import type { Db } from './db.ts';
import { detailsRouter } from './details.ts';
import { gameEventsRouter, gameServerRouter } from './game-server.ts';
import { HttpError } from './http.ts';
import { invitesRouter } from './invites.ts';
import { countCases, moderationRouter } from './moderation.ts';
import { countUnread, notificationsRouter } from './notifications.ts';
import { tournamentPage } from './page.ts';
import { playRouter } from './play.ts';
import { profilesRouter } from './profiles.ts';
import { staffRouter } from './staff.ts';
import { statsRouter } from './stats-api.ts';
import { teamsOf, teamsRouter } from './teams.ts';
import { tournamentsRouter } from './tournaments.ts';

const WEB = fileURLToPath(new URL('../../dist/web/', import.meta.url));

export function createApp(db: Db, config: Config, fetchFn: typeof fetch = fetch): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      // Link z zaproszeniem nie może wyciec do obcych stron.
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  // Przed sprawdzaniem Origin: te adresy woła serwer gry, a nie przeglądarka.
  app.use('/api', gameEventsRouter(db, config));
  app.use('/api', compressJson);
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { origin } = req.headers;
    // Zmiany tylko z naszej strony; przeglądarka zawsze wysyła Origin przy takich żądaniach.
    if (!['GET', 'HEAD'].includes(req.method) && origin !== config.origin) {
      throw new HttpError(403, 'BAD_ORIGIN', 'Żądanie z obcej strony.');
    }
    next();
  });
  app.use('/api', express.json({ limit: '20kb' }));
  app.get('/api/session', async (req, res) => {
    const user = await currentUser(db, req);
    const session: Session = {
      user: user && {
        ...user, teams: await teamsOf(db, user.id), ban: await banOf(db, user.id),
        toModerate: user.isAdmin ? await countCases(db) : 0,
        unread: await countUnread(db, user.id),
      },
      devLogin: config.devLogin,
    };
    res.json(session);
  });
  app.use('/api/auth', authRouter(db, config, fetchFn));
  app.use('/api', teamsRouter(db));
  app.use('/api', tournamentsRouter(db));
  app.use('/api', detailsRouter(db));
  app.use('/api', invitesRouter(db));
  app.use('/api', playRouter(db));
  app.use('/api', gameServerRouter(db, config));
  app.use('/api', statsRouter(db));
  app.use('/api', profilesRouter(db));
  app.use('/api', staffRouter(db));
  app.use('/api', adminRouter(db));
  app.use('/api', moderationRouter(db));
  app.use('/api', notificationsRouter(db, fetchFn));
  app.use('/api', () => {
    throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego adresu.');
  });

  if (existsSync(WEB)) {
    app.use(express.static(WEB));
    app.get(['/turnieje/:slug{/:tab}', '/zaproszenie/:slug/:token'], tournamentPage(db, `${WEB}index.html`, config.origin));
    app.get('/{*path}', (_req, res) => res.sendFile('index.html', { root: WEB }));
  }

  const onError: ErrorRequestHandler = (error, _req, res, _next) => {
    let status = 500;
    let body: ApiError['error'] = { code: 'INTERNAL', message: 'Coś poszło nie tak. Spróbuj ponownie.' };
    if (error instanceof HttpError) {
      status = error.status;
      body = { code: error.code, message: error.message };
    } else if (error?.type === 'entity.too.large') {
      status = 413;
      body = { code: 'TOO_LARGE', message: 'Plik jest za duży.' };
    } else if (error?.expose === true) {
      status = error.status;
      body = { code: 'BAD_REQUEST', message: 'Nieprawidłowe żądanie.' };
    } else {
      console.error(error);
    }
    res.status(status).json({ error: body } satisfies ApiError);
  };
  app.use(onError);
  return app;
}
