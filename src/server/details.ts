import { Router } from 'express';
import type { Request } from 'express';
import { MAX_DESCRIPTION, MAX_IMAGE_BYTES, MAX_PRIZE, MAX_PRIZE_NAME, MAX_PRIZES } from '../shared/tournament.ts';
import type { Archive, Prize } from '../shared/tournament.ts';
import { containing, notBanned } from './admin.ts';
import { currentUser } from './auth.ts';
import { rows, run } from './db.ts';
import type { Db } from './db.ts';
import { dateValue, HttpError, textField } from './http.ts';
import { imageBody, imageField } from './images.ts';
import { loadStages, winnerOf } from './play-state.ts';
import { SELECT_TEAM, summary as teamSummary } from './teams.ts';
import type { TeamRow } from './teams.ts';
import { invalid, SELECT_TOURNAMENT, slugParam, summary, tournamentAccess } from './tournament-access.ts';
import type { TournamentRow } from './tournament-access.ts';

const PAGE = 24;

function prizesField(value: unknown): Prize[] {
  if (!Array.isArray(value) || value.length > MAX_PRIZES) throw invalid(`Nagród może być najwyżej ${MAX_PRIZES}.`);
  const text = (entry: unknown, max: number) => {
    const clean = typeof entry === 'string' ? entry.normalize('NFC').replace(/\s+/g, ' ').trim() : '';
    if (!clean || clean.length > max) throw invalid(`Podaj, za co jest nagroda (do ${MAX_PRIZE_NAME} znaków), i samą nagrodę (do ${MAX_PRIZE}).`);
    return clean;
  };
  return value.map((entry) => ({ name: text(entry?.name, MAX_PRIZE_NAME), prize: text(entry?.prize, MAX_PRIZE) }));
}

function pageParam(req: Request): number {
  const { page = '1' } = req.query;
  if (typeof page !== 'string' || !/^[1-9]\d{0,3}$/.test(page)) throw invalid('Nie ma takiej strony archiwum.');
  return Number(page);
}

/** Opis, nagrody, planowany koniec i obrazek turnieju oraz archiwum zakończonych. */
export function detailsRouter(db: Db): Router {
  const router = Router();
  const { edit, find } = tournamentAccess(db);

  router.put('/tournaments/:slug/details', notBanned(db), async (req, res) => {
    const description = textField(req, 'description');
    if (description.length > MAX_DESCRIPTION) throw invalid(`Opis może mieć najwyżej ${MAX_DESCRIPTION} znaków.`);
    const prizes = prizesField(req.body.prizes);
    const endsAt = req.body.endsAt === null ? null : dateValue(req.body.endsAt);
    res.json(await edit(req, 'organizer', async (tx, { id, startsAt }) => {
      if (endsAt && endsAt < startsAt) throw invalid('Turniej nie może się skończyć przed startem.');
      await run(tx, 'UPDATE tournaments SET description = ?, prizes = ?, ends_at = ? WHERE id = ?',
        [description, JSON.stringify(prizes), endsAt, id]);
    }, 'any'));
  });

  router.get('/tournaments/:slug/image', async (req, res) => {
    // Obrazek szkicu i ukrytego turnieju jest tak samo niewidoczny jak one.
    const { id, status, hiddenReason } = await find(db, slugParam(req), await currentUser(db, req));
    const [image] = await rows<{ mime: string; data: Buffer }>(db,
      'SELECT mime, data FROM tournament_images WHERE tournament_id = ?', [id]);
    if (!image) throw new HttpError(404, 'NOT_FOUND', 'Turniej nie ma obrazka.');
    const scope = status === 'draft' || hiddenReason !== null ? 'private' : 'public';
    res.set('Cache-Control', `${scope}, max-age=31536000, immutable`).type(image.mime).send(image.data);
  });

  router.put('/tournaments/:slug/image', notBanned(db), imageBody(MAX_IMAGE_BYTES), async (req, res) => {
    const { mime, version, data } = imageField(req);
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'REPLACE INTO tournament_images (tournament_id, mime, version, data) VALUES (?, ?, ?, ?)',
        [id, mime, version, data]);
    }, 'any'));
  });

  router.delete('/tournaments/:slug/image', async (req, res) => {
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'DELETE FROM tournament_images WHERE tournament_id = ?', [id]);
    }, 'any'));
  });

  // Osobny adres, bo „archiwum” mógłby się nazywać także turniej.
  router.get('/archive', async (req, res) => {
    const page = pageParam(req);
    const query = typeof req.query.q === 'string' ? req.query.q.normalize('NFC').trim().slice(0, 60) : '';
    // O jeden więcej, żeby wiedzieć, czy jest następna strona.
    const found = await rows<TournamentRow>(db, `${SELECT_TOURNAMENT}
      WHERE t.status = 'finished' AND t.hidden_reason IS NULL AND t.name LIKE ?
      ORDER BY t.finished_at DESC, t.id DESC LIMIT ${PAGE + 1} OFFSET ${(page - 1) * PAGE}`, [containing(query)]);
    const tournaments = await Promise.all(found.slice(0, PAGE).map(async (row) => {
      const winner = winnerOf((await loadStages(db, row.id)).at(-1));
      const [team] = winner === null ? []
        : await rows<TeamRow>(db, `${SELECT_TEAM} JOIN registrations r ON r.team_id = t.id WHERE r.id = ?`, [winner]);
      return { ...summary(row), winner: team ? teamSummary(team) : null };
    }));
    res.json({ tournaments, more: found.length > PAGE } satisfies Archive);
  });

  return router;
}
