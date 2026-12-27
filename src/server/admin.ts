import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import type { Account, Ban, Person } from '../shared/api.ts';
import { currentUser, requireUser } from './auth.ts';
import type { User } from './auth.ts';
import { rows, run, transaction } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { dateValue, HttpError, idParam, textField } from './http.ts';

const MAX_REASON = 300;
const FOUND = 20;

/** Warunek SQL dla tabeli `bans`: ban, który nadal obowiązuje. */
export const ACTIVE_BAN = '(b.expires_at IS NULL OR b.expires_at > UTC_TIMESTAMP())';

export async function banOf(db: Db, userId: number): Promise<Ban | null> {
  const [ban] = await rows<{ reason: string; expiresAt: Date | null }>(db, `
    SELECT b.reason, b.expires_at AS expiresAt FROM bans b JOIN users u ON u.steam_id = b.steam_id
    WHERE u.id = ? AND ${ACTIVE_BAN}`, [userId]);
  return ban ? { reason: ban.reason, expiresAt: ban.expiresAt?.toISOString() ?? null } : null;
}

/** Rzuca, gdy któryś z graczy ma bana. Powód zna tylko on i administrator. */
export async function assertNotBanned(db: Queryable, userIds: readonly number[]): Promise<void> {
  if (userIds.length === 0) return;
  const banned = await rows<{ nick: string }>(db, `
    SELECT u.nick FROM users u JOIN bans b ON b.steam_id = u.steam_id
    WHERE ${ACTIVE_BAN} AND u.id IN (${userIds.map(() => '?').join(', ')}) ORDER BY u.nick`, [...userIds]);
  if (banned.length > 0) {
    throw new HttpError(409, 'PLAYER_BANNED', `Bana na tej stronie ma: ${banned.map(({ nick }) => nick).join(', ')}. Trzeba zmienić skład.`);
  }
}

/** Zbanowany nie zmienia niczego, co widzą inni. Mecze, w których już gra lub które prowadzi, toczą się dalej. */
export const notBanned = (db: Db): RequestHandler => async (req, _res, next) => {
  const user = await currentUser(db, req);
  if (user && await banOf(db, user.id)) throw new HttpError(403, 'BANNED', 'Masz bana, więc nie możesz teraz tego zrobić.');
  next();
};

export async function requireAdmin(db: Db, req: Request): Promise<User> {
  const user = await requireUser(db, req);
  if (!user.isAdmin) throw new HttpError(403, 'NOT_ADMIN', 'To może zrobić tylko administrator strony.');
  return user;
}

/** Zapisuje decyzję administratora. Gracza podaje się kontem, a drużynę i turniej nazwą. */
export const logModeration = (tx: Queryable, actor: User, action: string, target: { userId?: number | null; subject?: string }) =>
  run(tx, 'INSERT INTO moderation_log (actor_id, action, user_id, subject) VALUES (?, ?, ?, ?)',
    [actor.id, action, target.userId ?? null, target.subject ?? '']);

/** Konta i drużyny przeszukuje tylko ktoś, kto prowadzi turnieje. */
export async function requireOrganizer(db: Db, req: Request): Promise<void> {
  const user = await requireUser(db, req);
  if (user.isOrganizer || user.isAdmin) return;
  const [managed] = await rows(db, `
    SELECT id FROM tournaments WHERE owner_id = ?
    UNION ALL SELECT tournament_id FROM tournament_co_organizers WHERE user_id = ? LIMIT 1`, [user.id, user.id]);
  if (!managed) throw new HttpError(403, 'NOT_ORGANIZER', 'Szukać mogą tylko organizatorzy.');
}

export function queryParam(req: Request, max: number): string {
  const query = typeof req.query.q === 'string' ? req.query.q.normalize('NFC').trim() : '';
  if (query.length < 2 || query.length > max) throw new HttpError(400, 'INVALID_INPUT', 'Wpisz co najmniej 2 znaki.');
  return query;
}

export const containing = (query: string) => `%${query.replace(/[\\%_]/g, '\\$&')}%`;

/** Szuka po kawałku nicku, SteamID64 albo wklejonym adresie profilu z numerem. */
function search(req: Request): { where: string; params: string[] } {
  const query = queryParam(req, 200);
  const steamId = /(?<!\d)\d{17}(?!\d)/.exec(query)?.[0];
  if (steamId) return { where: 'u.steam_id = ?', params: [steamId] };
  // Usunięte konta mają zastępczy identyfikator na literę.
  return { where: "u.nick LIKE ? AND u.steam_id NOT LIKE 'x%'", params: [containing(query)] };
}

export function adminRouter(db: Db): Router {
  const router = Router();

  // Organizator wybiera z tej listy sędziów i zmienników.
  router.get('/people', async (req, res) => {
    await requireOrganizer(db, req);
    const { where, params } = search(req);
    res.json(await rows<Person>(db, `
      SELECT u.id, u.nick, u.avatar, u.steam_id AS steamId FROM users u
      WHERE ${where} ORDER BY CHAR_LENGTH(u.nick), u.nick, u.id LIMIT ${FOUND}`, params));
  });

  /** Bez `q`: organizatorzy i wszystkie obowiązujące bany, także bez konta na stronie. */
  router.get('/admin/accounts', async (req, res) => {
    await requireAdmin(db, req);
    const { where, params } = req.query.q === undefined
      ? { where: 'u.is_organizer OR b.steam_id IS NOT NULL', params: [] } : search(req);
    const columns = `b.steam_id IS NOT NULL AS banned, b.reason, b.expires_at AS expiresAt`;
    const found = await rows<Omit<Account, 'ban' | 'isOrganizer' | 'isAdmin'> & {
      isOrganizer: number; isAdmin: number; banned: number; reason: string | null; expiresAt: Date | null;
    }>(db, `
      SELECT u.id, u.nick, u.avatar, u.steam_id AS steamId, u.is_organizer AS isOrganizer, u.is_admin AS isAdmin, ${columns}
      FROM users u LEFT JOIN bans b ON b.steam_id = u.steam_id AND ${ACTIVE_BAN}
      WHERE ${where} ORDER BY u.nick, u.id LIMIT 200`, params);
    const orphans = req.query.q === undefined ? await rows<(typeof found)[number]>(db, `
      SELECT NULL AS id, '' AS nick, NULL AS avatar, b.steam_id AS steamId, 0 AS isOrganizer, 0 AS isAdmin, ${columns}
      FROM bans b LEFT JOIN users u ON u.steam_id = b.steam_id WHERE u.id IS NULL AND ${ACTIVE_BAN}`) : [];
    res.json([...found, ...orphans].map(({ banned, reason, expiresAt, ...account }): Account => ({
      ...account,
      isOrganizer: account.isOrganizer === 1,
      isAdmin: account.isAdmin === 1,
      ban: banned === 1 ? { reason: reason!, expiresAt: expiresAt?.toISOString() ?? null } : null,
    })));
  });

  router.put('/admin/accounts/:userId/organizer', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const value: unknown = req.body?.value;
    if (typeof value !== 'boolean') throw new HttpError(400, 'INVALID_INPUT', 'Nieznana decyzja.');
    const id = idParam(req, 'userId');
    const [target] = await rows<{ isAdmin: number }>(db,
      "SELECT is_admin AS isAdmin FROM users WHERE id = ? AND steam_id NOT LIKE 'x%'", [id]);
    if (!target) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego konta.');
    if (target.isAdmin === 1) throw new HttpError(409, 'IS_ADMIN', 'Administrator zawsze jest organizatorem.');
    await transaction(db, async (tx) => {
      await run(tx, 'UPDATE users SET is_organizer = ? WHERE id = ?', [value, id]);
      // Nadanie roli załatwia też wniosek o nią.
      if (value) await run(tx, 'DELETE FROM organizer_requests WHERE user_id = ?', [id]);
      await logModeration(tx, admin, value ? 'organizer_grant' : 'organizer_revoke', { userId: id });
    });
    res.status(204).end();
  });

  const steamIdParam = (req: Request): string => {
    const { steamId } = req.params;
    if (typeof steamId !== 'string' || !/^\d{17}$/.test(steamId)) {
      throw new HttpError(400, 'INVALID_INPUT', 'Podaj SteamID64, czyli 17 cyfr.');
    }
    return steamId;
  };

  router.put('/admin/bans/:steamId', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const steamId = steamIdParam(req);
    const reason = textField(req, 'reason');
    if (!reason || reason.length > MAX_REASON) throw new HttpError(400, 'INVALID_INPUT', `Podaj powód, do ${MAX_REASON} znaków.`);
    const expiresAt = req.body.expiresAt == null ? null : dateValue(req.body.expiresAt);
    if (expiresAt && expiresAt.getTime() <= Date.now()) throw new HttpError(400, 'INVALID_INPUT', 'Koniec bana musi być w przyszłości.');
    const [target] = await rows<{ id: number; isAdmin: number }>(db,
      'SELECT id, is_admin AS isAdmin FROM users WHERE steam_id = ?', [steamId]);
    if (target?.isAdmin === 1) throw new HttpError(409, 'IS_ADMIN', 'Nie można zbanować administratora.');
    await transaction(db, async (tx) => {
      await run(tx, 'REPLACE INTO bans (steam_id, reason, expires_at) VALUES (?, ?, ?)', [steamId, reason, expiresAt]);
      await logModeration(tx, admin, 'ban', { userId: target?.id ?? null });
    });
    res.status(204).end();
  });

  router.delete('/admin/bans/:steamId', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const steamId = steamIdParam(req);
    await transaction(db, async (tx) => {
      const { affectedRows } = await run(tx, 'DELETE FROM bans WHERE steam_id = ?', [steamId]);
      if (affectedRows === 0) return;
      const [target] = await rows<{ id: number }>(tx, 'SELECT id FROM users WHERE steam_id = ?', [steamId]);
      await logModeration(tx, admin, 'unban', { userId: target?.id ?? null });
    });
    res.status(204).end();
  });

  return router;
}
