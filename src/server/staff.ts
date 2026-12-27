import { Router } from 'express';
import { MAX_ANNOUNCEMENT, MAX_ANNOUNCEMENTS, MAX_CO_ORGANIZERS, MAX_JUDGES } from '../shared/tournament.ts';
import type { MemberRole } from '../shared/api.ts';
import { assertNotBanned, notBanned } from './admin.ts';
import { audit } from './audit.ts';
import { rows, run } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError, idParam, streamField, textField } from './http.ts';
import { notify, tellDiscord } from './notify.ts';
import { invalid, tournamentAccess } from './tournament-access.ts';

/** Narzędzia organizatora dostępne przed startem i w trakcie: współorganizatorzy, sędziowie, ogłoszenia, awaryjna zmiana składu. */
export function staffRouter(db: Db): Router {
  const router = Router();
  const { edit, findRegistration } = tournamentAccess(db);

  async function assertAccount(tx: Queryable, id: number) {
    const [found] = await rows(tx, "SELECT id FROM users WHERE id = ? AND steam_id NOT LIKE 'x%'", [id]);
    if (!found) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego konta.');
  }

  router.put('/tournaments/:slug/judges/:userId', async (req, res) => {
    const judge = idParam(req, 'userId');
    res.json(await edit(req, 'organizer', async (tx, { id, organizerIds }, user) => {
      if (organizerIds.includes(judge)) throw invalid('Organizator może już wszystko to, co sędzia.');
      await assertAccount(tx, judge);
      const judges = await rows<{ userId: number }>(tx,
        'SELECT user_id AS userId FROM tournament_judges WHERE tournament_id = ?', [id]);
      if (judges.some(({ userId }) => userId === judge)) return;
      if (judges.length >= MAX_JUDGES) throw new HttpError(409, 'TOO_MANY_JUDGES', `Turniej może mieć najwyżej ${MAX_JUDGES} sędziów.`);
      await run(tx, 'INSERT INTO tournament_judges (tournament_id, user_id) VALUES (?, ?)', [id, judge]);
      await audit(tx, id, user.id, 'judge_add', { playerIds: [judge] });
    }, 'any'));
  });

  router.delete('/tournaments/:slug/judges/:userId', async (req, res) => {
    const judge = idParam(req, 'userId');
    res.json(await edit(req, 'organizer', async (tx, { id }, user) => {
      const { affectedRows } = await run(tx,
        'DELETE FROM tournament_judges WHERE tournament_id = ? AND user_id = ?', [id, judge]);
      if (affectedRows > 0) await audit(tx, id, user.id, 'judge_remove', { playerIds: [judge] });
    }, 'any'));
  });

  router.put('/tournaments/:slug/co-organizers/:userId', async (req, res) => {
    const added = idParam(req, 'userId');
    res.json(await edit(req, 'owner', async (tx, { id, ownerId, organizerIds }, user) => {
      if (added === ownerId) throw invalid('To Ty prowadzisz ten turniej.');
      if (organizerIds.includes(added)) return;
      await assertAccount(tx, added);
      if (organizerIds.length > MAX_CO_ORGANIZERS) {
        throw new HttpError(409, 'TOO_MANY_ORGANIZERS', `Turniej może mieć najwyżej ${MAX_CO_ORGANIZERS} współorganizatorów.`);
      }
      await run(tx, 'INSERT INTO tournament_co_organizers (tournament_id, user_id) VALUES (?, ?)', [id, added]);
      // Może teraz więcej niż sędzia, więc druga rola tylko by myliła.
      await run(tx, 'DELETE FROM tournament_judges WHERE tournament_id = ? AND user_id = ?', [id, added]);
      await audit(tx, id, user.id, 'organizer_add', { playerIds: [added] });
    }, 'any'));
  });

  router.delete('/tournaments/:slug/co-organizers/:userId', async (req, res) => {
    const removed = idParam(req, 'userId');
    res.json(await edit(req, 'owner', async (tx, { id }, user) => {
      const { affectedRows } = await run(tx,
        'DELETE FROM tournament_co_organizers WHERE tournament_id = ? AND user_id = ?', [id, removed]);
      if (affectedRows > 0) await audit(tx, id, user.id, 'organizer_remove', { playerIds: [removed] });
    }, 'any'));
  });

  router.put('/tournaments/:slug/stream', async (req, res) => {
    const url = streamField(req);
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'UPDATE tournaments SET stream_url = ? WHERE id = ?', [url, id]);
    }, 'any'));
  });

  router.post('/tournaments/:slug/announcements', notBanned(db), async (req, res) => {
    const text = textField(req, 'text');
    if (!text || text.length > MAX_ANNOUNCEMENT) throw invalid(`Ogłoszenie może mieć od 1 do ${MAX_ANNOUNCEMENT} znaków.`);
    res.status(201).json(await edit(req, 'organizer', async (tx, { id, status }, user) => {
      const existing = await rows(tx, 'SELECT id FROM announcements WHERE tournament_id = ?', [id]);
      if (existing.length >= MAX_ANNOUNCEMENTS) {
        throw new HttpError(409, 'TOO_MANY_ANNOUNCEMENTS', `Turniej może mieć najwyżej ${MAX_ANNOUNCEMENTS} ogłoszeń. Usuń któreś stare.`);
      }
      await run(tx, 'INSERT INTO announcements (tournament_id, body) VALUES (?, ?)', [id, text]);
      // Szkicu nikt poza organizatorami nie widzi.
      if (status === 'draft') return;
      await notify(tx, id, 'announcement', 'everyone', { except: user.id });
      await tellDiscord(tx, id, `**Ogłoszenie:** ${text}`);
    }, 'any'));
  });

  router.delete('/tournaments/:slug/announcements/:announcementId', async (req, res) => {
    const announcement = idParam(req, 'announcementId');
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'DELETE FROM announcements WHERE id = ? AND tournament_id = ?', [announcement, id]);
    }, 'any'));
  });

  // Zmienia tylko skład w turnieju. Stała drużyna na stronie zostaje taka, jaka jest.
  router.put('/tournaments/:slug/registrations/:registrationId/players/:userId', async (req, res) => {
    const leaving = idParam(req, 'userId');
    const replacement: unknown = req.body?.replacementId;
    if (typeof replacement !== 'number' || !Number.isInteger(replacement) || replacement === leaving) {
      throw invalid('Wybierz gracza, który wchodzi do składu.');
    }
    res.json(await edit(req, 'organizer', async (tx, tournament, user) => {
      const registration = await findRegistration(tx, req, tournament.id);
      if (tournament.status === 'finished') throw new HttpError(409, 'FINISHED', 'Turniej już się zakończył.');
      if (registration.status !== 'accepted') throw new HttpError(409, 'NOT_ACCEPTED', 'Ta drużyna nie jest przyjęta do turnieju.');
      const players = await rows<{ userId: number; registrationId: number; role: MemberRole }>(tx, `
        SELECT user_id AS userId, registration_id AS registrationId, role FROM registration_players
        WHERE tournament_id = ? AND user_id IN (?, ?)`, [tournament.id, leaving, replacement]);
      const out = players.find((player) => player.userId === leaving && player.registrationId === registration.id);
      const into = players.find((player) => player.userId === replacement);
      if (!out) throw new HttpError(404, 'NOT_IN_ROSTER', 'Tego gracza nie ma już w składzie. Odśwież stronę.');
      if (into && into.registrationId !== registration.id) {
        throw new HttpError(409, 'PLAYER_TAKEN', 'Ten gracz gra już w tym turnieju w innej drużynie.');
      }
      if (into && into.role === out.role) throw invalid('Obaj gracze są już w składzie w tej samej roli.');
      await assertAccount(tx, replacement);
      await assertNotBanned(tx, [replacement]);
      if (into) {
        // Rezerwowy zamienia się miejscem z graczem.
        for (const [userId, role] of [[leaving, into.role], [replacement, out.role]] as const) {
          await run(tx, 'UPDATE registration_players SET role = ? WHERE registration_id = ? AND user_id = ?',
            [role, registration.id, userId]);
        }
      } else {
        await run(tx, 'UPDATE registration_players SET user_id = ? WHERE registration_id = ? AND user_id = ?',
          [replacement, registration.id, leaving]);
      }
      const [team] = await rows<{ name: string }>(tx, 'SELECT name FROM teams WHERE id = ?', [registration.teamId]);
      await audit(tx, tournament.id, user.id, 'roster_change', { teams: [team!.name], playerIds: [leaving, replacement] });
    }, 'any'));
  });

  return router;
}
