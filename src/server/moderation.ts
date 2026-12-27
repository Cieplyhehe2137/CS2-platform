import { Router } from 'express';
import type { Request } from 'express';
import { DELETED_NICK, MAX_REPORT, REQUEST_AGAIN_DAYS } from '../shared/api.ts';
import type { Moderation, OrganizerRequest, Person, ReportKind } from '../shared/api.ts';
import { logModeration, notBanned, requireAdmin } from './admin.ts';
import { currentUser, requireUser } from './auth.ts';
import type { User } from './auth.ts';
import { isDuplicate, rows, run, transaction } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError, idParam, textField } from './http.ts';
import { nameAndTag, withUniqueName } from './teams.ts';
import { invalid, slugParam, tournamentAccess } from './tournament-access.ts';

const MAX_OPEN_REPORTS = 10;
const MAX_HIDDEN_REASON = 300;
const LOG = 50;
const DAY = 86_400_000;
const noTeam = () => new HttpError(404, 'NOT_FOUND', 'Nie ma takiej drużyny.');

function required(req: Request, name: string, max: number): string {
  const text = textField(req, name);
  if (!text || text.length > max) throw invalid(`Napisz od 1 do ${max} znaków.`);
  return text;
}

/** Ile drużyn, turniejów i wniosków czeka na administratora. */
export async function countCases(db: Queryable): Promise<number> {
  const [found] = await rows<{ cases: number }>(db, `
    SELECT (SELECT COUNT(*) FROM organizer_requests WHERE rejected_at IS NULL)
      + (SELECT COUNT(DISTINCT team_id) FROM content_reports)
      + (SELECT COUNT(DISTINCT tournament_id) FROM content_reports) AS cases`);
  return Number(found!.cases);
}

/** Zgłoszenia do administratora, wnioski o rolę organizatora i jego decyzje. */
export function moderationRouter(db: Db): Router {
  const router = Router();
  const { find, show } = tournamentAccess(db);

  async function report(user: User, target: { teamId: number } | { tournamentId: number }, reason: string) {
    const [teamId, tournamentId] = 'teamId' in target ? [target.teamId, null] : [null, target.tournamentId];
    try {
      await transaction(db, async (tx) => {
        // Blokada konta, żeby równoczesne zgłoszenia nie przeszły ponad limit.
        await rows(tx, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
        const open = await rows(tx, 'SELECT id FROM content_reports WHERE reporter_id = ?', [user.id]);
        if (open.length >= MAX_OPEN_REPORTS) {
          throw new HttpError(409, 'TOO_MANY_REPORTS', 'Masz już dużo zgłoszeń, które czekają na administratora.');
        }
        await run(tx, 'INSERT INTO content_reports (reporter_id, team_id, tournament_id, reason) VALUES (?, ?, ?, ?)',
          [user.id, teamId, tournamentId, reason]);
      });
    } catch (error) {
      if (isDuplicate(error)) throw new HttpError(409, 'REPORT_PENDING', 'Twoje zgłoszenie w tej sprawie już czeka na administratora.');
      throw error;
    }
  }

  router.post('/teams/:id/report', notBanned(db), async (req, res) => {
    const user = await requireUser(db, req);
    const teamId = idParam(req, 'id');
    const reason = required(req, 'reason', MAX_REPORT);
    const [team] = await rows(db, 'SELECT id FROM teams WHERE id = ?', [teamId]);
    if (!team) throw noTeam();
    await report(user, { teamId }, reason);
    res.status(204).end();
  });

  router.post('/tournaments/:slug/report', notBanned(db), async (req, res) => {
    const user = await requireUser(db, req);
    const reason = required(req, 'reason', MAX_REPORT);
    const { id } = await find(db, slugParam(req), user);
    await report(user, { tournamentId: id }, reason);
    res.status(204).end();
  });

  async function requestOf(source: Queryable, userId: number): Promise<OrganizerRequest> {
    const [found] = await rows<{ rejectedAt: Date | null }>(source,
      'SELECT rejected_at AS rejectedAt FROM organizer_requests WHERE user_id = ?', [userId]);
    if (!found) return { status: 'none', againAt: null };
    if (!found.rejectedAt) return { status: 'pending', againAt: null };
    return { status: 'rejected', againAt: new Date(found.rejectedAt.getTime() + REQUEST_AGAIN_DAYS * DAY).toISOString() };
  }

  router.get('/organizer-request', async (req, res) => {
    res.json(await requestOf(db, (await requireUser(db, req)).id));
  });

  router.post('/organizer-request', notBanned(db), async (req, res) => {
    const user = await requireUser(db, req);
    const note = required(req, 'note', MAX_REPORT);
    if (user.isOrganizer || user.isAdmin) throw new HttpError(409, 'IS_ORGANIZER', 'Możesz już tworzyć turnieje.');
    await transaction(db, async (tx) => {
      await rows(tx, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [user.id]);
      const { status, againAt } = await requestOf(tx, user.id);
      if (status === 'pending') throw new HttpError(409, 'REQUEST_PENDING', 'Twój wniosek już czeka na decyzję.');
      if (againAt && Date.parse(againAt) > Date.now()) {
        throw new HttpError(409, 'REQUEST_TOO_SOON', `Po odmowie poprosić ponownie można po ${REQUEST_AGAIN_DAYS} dniach.`);
      }
      await run(tx, 'REPLACE INTO organizer_requests (user_id, note) VALUES (?, ?)', [user.id, note]);
    });
    res.status(201).json(await requestOf(db, user.id));
  });

  router.get('/admin/moderation', async (req, res) => {
    await requireAdmin(db, req);
    const [requests, reports, hidden, log] = await Promise.all([
      rows<Person & { note: string; createdAt: Date }>(db, `
        SELECT u.id, u.nick, u.avatar, u.steam_id AS steamId, r.note, r.created_at AS createdAt
        FROM organizer_requests r JOIN users u ON u.id = r.user_id
        WHERE r.rejected_at IS NULL ORDER BY r.created_at, u.id`),
      rows<{ teamId: number | null; tournamentId: number | null; slug: string | null; name: string; reporter: string; reason: string; createdAt: Date }>(db, `
        SELECT r.team_id AS teamId, r.tournament_id AS tournamentId, t.slug, IFNULL(m.name, t.name) AS name,
               u.nick AS reporter, r.reason, r.created_at AS createdAt
        FROM content_reports r JOIN users u ON u.id = r.reporter_id
        LEFT JOIN teams m ON m.id = r.team_id LEFT JOIN tournaments t ON t.id = r.tournament_id
        ORDER BY r.id`),
      rows<Moderation['hidden'][number]>(db, `
        SELECT slug, name, hidden_reason AS reason FROM tournaments WHERE hidden_reason IS NOT NULL ORDER BY id DESC`),
      rows<{ id: number; actor: string | null; action: string; nick: string | null; subject: string; createdAt: Date }>(db, `
        SELECT l.id, a.nick AS actor, l.action, u.nick, l.subject, l.created_at AS createdAt
        FROM moderation_log l LEFT JOIN users a ON a.id = l.actor_id LEFT JOIN users u ON u.id = l.user_id
        ORDER BY l.id DESC LIMIT ${LOG}`),
    ]);
    const targets = Map.groupBy(reports, ({ teamId, tournamentId }) => (teamId ? `teams/${teamId}` : `tournaments/${tournamentId}`));
    const body: Moderation = {
      requests: requests.map(({ note, createdAt, ...user }) => ({ user, note, createdAt: createdAt.toISOString() })),
      reports: [...targets.values()].map((entries) => {
        const { teamId, tournamentId, slug, name } = entries[0]!;
        return {
          kind: teamId ? 'teams' : 'tournaments',
          id: (teamId ?? tournamentId)!,
          name,
          path: teamId ? `/druzyny/${teamId}` : `/turnieje/${slug}`,
          entries: entries.map(({ reporter, reason, createdAt }) => ({ reporter, reason, createdAt: createdAt.toISOString() })),
        };
      }),
      hidden,
      log: log.map(({ actor, nick, subject, createdAt, ...entry }) => ({
        ...entry, actor: actor ?? DELETED_NICK, subject: nick ?? subject, createdAt: createdAt.toISOString(),
      })),
    };
    res.json(body);
  });

  router.put('/admin/organizer-requests/:userId', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const userId = idParam(req, 'userId');
    const accept: unknown = req.body?.accept;
    if (typeof accept !== 'boolean') throw invalid('Nieznana decyzja.');
    await transaction(db, async (tx) => {
      const [request] = await rows(tx,
        'SELECT user_id FROM organizer_requests WHERE user_id = ? AND rejected_at IS NULL FOR UPDATE', [userId]);
      if (!request) throw new HttpError(404, 'NOT_FOUND', 'Nie ma już takiego wniosku.');
      if (accept) {
        await run(tx, 'UPDATE users SET is_organizer = TRUE WHERE id = ?', [userId]);
        await run(tx, 'DELETE FROM organizer_requests WHERE user_id = ?', [userId]);
      } else {
        // Treść nie jest już potrzebna, a data pilnuje, kiedy można poprosić ponownie.
        await run(tx, "UPDATE organizer_requests SET rejected_at = UTC_TIMESTAMP(), note = '' WHERE user_id = ?", [userId]);
      }
      await logModeration(tx, admin, accept ? 'organizer_grant' : 'request_reject', { userId });
    });
    res.status(204).end();
  });

  /** Zamyka wszystkie zgłoszenia jednej drużyny albo turnieju. */
  router.delete('/admin/reports/:kind/:id', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const kind = req.params.kind as ReportKind;
    if (kind !== 'teams' && kind !== 'tournaments') throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego zgłoszenia.');
    const id = idParam(req, 'id');
    await transaction(db, async (tx) => {
      const { affectedRows } = await run(tx,
        `DELETE FROM content_reports WHERE ${kind === 'teams' ? 'team_id' : 'tournament_id'} = ?`, [id]);
      if (affectedRows === 0) return;
      const [target] = await rows<{ name: string }>(tx, `SELECT name FROM ${kind} WHERE id = ?`, [id]);
      await logModeration(tx, admin, 'reports_close', { subject: target?.name ?? '' });
    });
    res.status(204).end();
  });

  router.put('/admin/teams/:id', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const id = idParam(req, 'id');
    const { name, tag } = nameAndTag(req);
    await withUniqueName(() => transaction(db, async (tx) => {
      const [before] = await rows<{ name: string; tag: string }>(tx, 'SELECT name, tag FROM teams WHERE id = ? FOR UPDATE', [id]);
      if (!before) throw noTeam();
      if (before.name === name && before.tag === tag) return;
      await run(tx, 'UPDATE teams SET name = ?, tag = ? WHERE id = ?', [name, tag, id]);
      await logModeration(tx, admin, 'team_rename', { subject: `${before.name} (${before.tag}) → ${name} (${tag})` });
    }));
    res.status(204).end();
  });

  router.delete('/admin/teams/:id/logo', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const id = idParam(req, 'id');
    await transaction(db, async (tx) => {
      const [team] = await rows<{ name: string }>(tx, 'SELECT name FROM teams WHERE id = ?', [id]);
      if (!team) throw noTeam();
      const { affectedRows } = await run(tx, 'DELETE FROM team_logos WHERE team_id = ?', [id]);
      if (affectedRows > 0) await logModeration(tx, admin, 'team_logo', { subject: team.name });
    });
    res.status(204).end();
  });

  // Ukrycie niczego nie kasuje, więc organizator może poprawić turniej, a administrator go odkryć.
  router.put('/tournaments/:slug/hidden', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const reason = req.body?.reason === null ? null : required(req, 'reason', MAX_HIDDEN_REASON);
    const slug = slugParam(req);
    const { id, name, hiddenReason } = await find(db, slug, admin);
    await transaction(db, async (tx) => {
      await run(tx, 'UPDATE tournaments SET hidden_reason = ? WHERE id = ?', [reason, id]);
      if (reason !== hiddenReason) await logModeration(tx, admin, reason === null ? 'tournament_show' : 'tournament_hide', { subject: name });
    });
    res.json(await show(slug, await currentUser(db, req)));
  });

  // Np. turniej testowy albo rozegrany na niby.
  router.put('/tournaments/:slug/ranked', async (req, res) => {
    const admin = await requireAdmin(db, req);
    const ranked: unknown = req.body?.ranked;
    if (typeof ranked !== 'boolean') throw invalid('Nieznana decyzja.');
    const slug = slugParam(req);
    const { id, name } = await find(db, slug, admin);
    await transaction(db, async (tx) => {
      const { affectedRows } = await run(tx, 'UPDATE tournaments SET ranked = ? WHERE id = ? AND ranked <> ?', [ranked, id, ranked]);
      if (affectedRows > 0) await logModeration(tx, admin, ranked ? 'tournament_rank' : 'tournament_unrank', { subject: name });
    });
    res.json(await show(slug, admin));
  });

  return router;
}
