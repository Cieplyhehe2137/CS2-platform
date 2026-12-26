import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type { CookieOptions, Request, Response } from 'express';
import { deleteAccount } from './account.ts';
import type { Config } from './config.ts';
import { rows, run } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, readCookie, textField } from './http.ts';
import { fetchSteamProfile, steamLoginUrl, verifySteamLogin } from './steam.ts';
import type { SteamProfile } from './steam.ts';

const SESSION_COOKIE = 'session';
const LOGIN_COOKIE = 'steam_login';
const SESSION_DAYS = 30;
const LOGIN_MINUTES = 10;

export interface User {
  id: number;
  nick: string;
  avatar: string | null;
  isOrganizer: boolean;
  isAdmin: boolean;
}

const hash = (token: string) => createHash('sha256').update(token).digest();

export async function currentUser(db: Db, req: Request): Promise<User | null> {
  const token = readCookie(req, SESSION_COOKIE);
  if (!token) return null;
  const [user] = await rows<Omit<User, 'isOrganizer' | 'isAdmin'> & { isOrganizer: number; isAdmin: number }>(db, `
    SELECT u.id, u.nick, u.avatar, u.is_organizer AS isOrganizer, u.is_admin AS isAdmin
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP()`, [hash(token)]);
  return user ? { ...user, isOrganizer: user.isOrganizer === 1, isAdmin: user.isAdmin === 1 } : null;
}

export async function requireUser(db: Db, req: Request): Promise<User> {
  const user = await currentUser(db, req);
  if (!user) throw new HttpError(401, 'NOT_LOGGED_IN', 'Zaloguj się, żeby to zrobić.');
  return user;
}

/** Ścieżka na naszej stronie albo strona główna; nigdy obcy adres. */
function safePath(value: unknown, origin: string): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/';
  const url = URL.canParse(value, origin) ? new URL(value, origin) : null;
  return url?.origin === origin ? url.pathname + url.search : '/';
}

export function authRouter(db: Db, config: Config, fetchFn: typeof fetch): Router {
  const router = Router();
  const cookie: CookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.origin.startsWith('https:'),
    path: '/',
  };
  const callback = (state: string) => `${config.origin}/api/auth/steam/callback?state=${state}`;

  async function logIn(res: Response, steamId: string, profile: SteamProfile | null) {
    // Bez profilu zostaje dotychczasowy nick, a nowe konto dostaje zastępczy.
    await run(db, `
      INSERT INTO users (steam_id, nick, avatar) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE nick = IF(?, ?, nick), avatar = IF(?, ?, avatar)`,
    [steamId, profile?.nick ?? `Gracz ${steamId.slice(-5)}`, profile?.avatar ?? null,
      profile !== null, profile?.nick ?? null, profile !== null, profile?.avatar ?? null]);
    const token = randomBytes(32).toString('base64url');
    await run(db, 'DELETE FROM sessions WHERE expires_at <= UTC_TIMESTAMP()');
    await run(db, 'DELETE FROM bans WHERE expires_at <= UTC_TIMESTAMP()');
    await run(db, `
      INSERT INTO sessions (token_hash, user_id, expires_at)
      SELECT ?, id, UTC_TIMESTAMP() + INTERVAL ${SESSION_DAYS} DAY FROM users WHERE steam_id = ?`,
    [hash(token), steamId]);
    res.cookie(SESSION_COOKIE, token, { ...cookie, maxAge: SESSION_DAYS * 86_400_000 });
  }

  router.get('/steam', (req, res) => {
    const state = randomBytes(16).toString('base64url');
    const next = Buffer.from(safePath(req.query.next, config.origin)).toString('base64url');
    res.cookie(LOGIN_COOKIE, `${state}.${next}`, { ...cookie, maxAge: LOGIN_MINUTES * 60_000 });
    res.redirect(steamLoginUrl(config.origin, callback(state)));
  });

  router.get('/steam/callback', async (req, res) => {
    // `state` z ciasteczka wiąże odpowiedź z przeglądarką, która zaczęła logowanie.
    const [state = '', next = ''] = (readCookie(req, LOGIN_COOKIE) ?? '').split('.');
    res.clearCookie(LOGIN_COOKIE, cookie);
    const query = new URL(req.originalUrl, config.origin).searchParams;
    const received = query.get('state') ?? '';
    const sameBrowser = state !== '' && timingSafeEqual(hash(state), hash(received));
    let steamId: string | null = null;
    if (sameBrowser) {
      try {
        steamId = await verifySteamLogin(query, callback(state), fetchFn);
      } catch (error) {
        console.error('Steam: weryfikacja logowania nie powiodła się', error);
      }
    }
    if (!steamId) return res.redirect('/?logowanie=blad');
    await logIn(res, steamId, await fetchSteamProfile(steamId, config.steamApiKey, fetchFn));
    res.redirect(safePath(Buffer.from(next, 'base64url').toString(), config.origin));
  });

  router.post('/logout', async (req, res) => {
    const token = readCookie(req, SESSION_COOKIE);
    if (token) await run(db, 'DELETE FROM sessions WHERE token_hash = ?', [hash(token)]);
    res.clearCookie(SESSION_COOKIE, cookie).status(204).end();
  });

  router.delete('/account', async (req, res) => {
    await deleteAccount(db, (await requireUser(db, req)).id);
    res.clearCookie(SESSION_COOKIE, cookie).status(204).end();
  });

  if (config.devLogin) {
    router.post('/dev', async (req, res) => {
      const nick = textField(req, 'nick');
      if (!nick || nick.length > 32) throw new HttpError(400, 'INVALID_INPUT', 'Podaj nick, do 32 znaków.');
      // Zakres poza prawdziwymi kontami Steam, stały dla danego nicku.
      const number = hash(nick.toLowerCase()).readUInt32BE() % 1_000_000_000;
      await logIn(res, `00000000${String(number).padStart(9, '0')}`, { nick, avatar: null });
      res.status(204).end();
    });
  }
  return router;
}
