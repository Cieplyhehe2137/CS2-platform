import { Router } from 'express';
import type { Notice, NoticeKind } from '../shared/api.ts';
import { notBanned } from './admin.ts';
import { requireUser } from './auth.ts';
import { rows, run } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { isWebhook, sendToDiscord } from './discord.ts';
import { HttpError, textField } from './http.ts';
import { plain } from './notify.ts';
import { invalid, slugParam, tournamentAccess } from './tournament-access.ts';

const SHOWN = 50;
/** Ukryty turniej znika też z powiadomień. */
const VISIBLE = 'FROM notifications n JOIN tournaments t ON t.id = n.tournament_id AND t.hidden_reason IS NULL';

export async function countUnread(db: Queryable, userId: number): Promise<number> {
  const [found] = await rows<{ unread: number }>(db,
    `SELECT COUNT(*) AS unread ${VISIBLE} WHERE n.user_id = ? AND n.read_at IS NULL`, [userId]);
  return found!.unread;
}

export function notificationsRouter(db: Db, fetchFn: typeof fetch): Router {
  const router = Router();
  const { edit, find } = tournamentAccess(db);

  router.get('/notifications', async (req, res) => {
    const user = await requireUser(db, req);
    const found = await rows<{
      id: number; kind: NoticeKind; slug: string; name: string; teamA: string | null; teamB: string | null;
      eventAt: Date | null; scheduledAt: Date | null; createdAt: Date; readAt: Date | null;
    }>(db, `
      SELECT n.id, n.kind, t.slug, t.name, ta.name AS teamA, tb.name AS teamB, n.event_at AS eventAt,
             s.scheduled_at AS scheduledAt, n.created_at AS createdAt, n.read_at AS readAt
      ${VISIBLE}
      LEFT JOIN registrations ra ON ra.id = n.team_a LEFT JOIN teams ta ON ta.id = ra.team_id
      LEFT JOIN registrations rb ON rb.id = n.team_b LEFT JOIN teams tb ON tb.id = rb.team_id
      LEFT JOIN match_schedule s ON n.kind = 'opponent' AND s.stage_id = n.stage_id AND s.match_key = n.match_key
      WHERE n.user_id = ? ORDER BY n.id DESC LIMIT ${SHOWN}`, [user.id]);
    res.json(found.map(({ id, kind, slug, name, teamA, teamB, eventAt, scheduledAt, createdAt, readAt }): Notice => ({
      id, kind,
      tournament: { slug, name },
      teams: [teamA, teamB].filter((team) => team !== null),
      at: (eventAt ?? scheduledAt)?.toISOString() ?? null,
      createdAt: createdAt.toISOString(),
      read: readAt !== null,
    })));
  });

  // `upTo` to najnowsze, które gracz widział, więc nic nowszego nie zginie.
  router.put('/notifications/read', async (req, res) => {
    const user = await requireUser(db, req);
    const upTo: unknown = req.body?.upTo;
    if (typeof upTo !== 'number' || !Number.isSafeInteger(upTo)) throw invalid('Nieznane powiadomienie.');
    await run(db, 'UPDATE notifications SET read_at = UTC_TIMESTAMP() WHERE user_id = ? AND id <= ? AND read_at IS NULL', [user.id, upTo]);
    res.status(204).end();
  });

  // Pusty adres odłącza kanał. Nowy sprawdzamy od razu wiadomością próbną.
  router.put('/tournaments/:slug/discord', notBanned(db), async (req, res) => {
    const user = await requireUser(db, req);
    const url = textField(req, 'url');
    if (url && !isWebhook(url)) throw invalid('To nie jest adres webhooka Discorda. Zaczyna się od https://discord.com/api/webhooks/.');
    const tournament = await find(db, slugParam(req), user);
    if (!tournament.organizerIds.includes(user.id)) {
      throw new HttpError(403, 'NOT_MANAGER', 'Tylko organizator tego turnieju może to zrobić.');
    }
    if (url) {
      const status = await sendToDiscord(url, `Połączono z turniejem **${plain(tournament.name)}**. Tu pojawią się pary, terminy, wyniki i ogłoszenia.`, fetchFn);
      if (status < 200 || status >= 300) {
        throw new HttpError(409, 'DISCORD_FAILED', status === 0 || status >= 500
          ? 'Discord nie odpowiada. Spróbuj za chwilę.' : 'Discord odrzucił ten adres. Skopiuj go jeszcze raz.');
      }
    }
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'UPDATE tournaments SET discord_webhook = ? WHERE id = ?', [url || null, id]);
      await run(tx, 'DELETE FROM discord_outbox WHERE tournament_id = ?', [id]);
    }, 'any'));
  });

  return router;
}
