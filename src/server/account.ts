import { randomBytes } from 'node:crypto';
import { DELETED_NICK } from '../shared/api.ts';
import { rows, run, transaction } from './db.ts';
import type { Db } from './db.ts';
import { HttpError } from './http.ts';

const NOTE = 'Uwaga usunięta razem z kontem.';

const conflict = (code: string, message: string) => new HttpError(409, code, message);

/**
 * Usuwa dane gracza. Rozegrane turnieje muszą zostać czytelne, więc gdy coś w nich
 * wskazuje na konto, zostaje pusty wiersz bez SteamID, nicku i avatara.
 */
export async function deleteAccount(db: Db, userId: number): Promise<void> {
  await transaction(db, async (tx) => {
    // Kolejność blokad jak w zapisach: najpierw turnieje, potem drużyny.
    const owned = await rows<{ name: string; status: string }>(tx,
      'SELECT name, status FROM tournaments WHERE owner_id = ? FOR UPDATE', [userId]);
    const active = owned.find(({ status }) => status === 'published' || status === 'running');
    if (active) {
      throw conflict('ORGANIZES_TOURNAMENT',
        `Prowadzisz turniej ${active.name}. Najpierw go dokończ albo usuń przed startem.`);
    }
    await rows(tx, `
      SELECT id FROM tournaments WHERE status = 'published' AND id IN (
        SELECT r.tournament_id FROM registrations r JOIN team_members m ON m.team_id = r.team_id
        WHERE m.user_id = ?) ORDER BY id FOR UPDATE`, [userId]);
    const teams = await rows<{ id: number; name: string }>(tx,
      'SELECT id, name FROM teams WHERE captain_id = ? ORDER BY id FOR UPDATE', [userId]);
    for (const { id, name } of teams) {
      const [other] = await rows(tx,
        'SELECT user_id FROM team_members WHERE team_id = ? AND user_id <> ? LIMIT 1 LOCK IN SHARE MODE', [id, userId]);
      if (other) {
        throw conflict('CAPTAIN_OF_TEAM',
          `Jesteś kapitanem drużyny ${name}. Najpierw przekaż komuś opaskę albo usuń drużynę.`);
      }
    }

    // Zgłoszenia, w których nic jeszcze nie rozegrano, nie są historią.
    await run(tx, `
      DELETE p FROM registration_players p JOIN registrations r ON r.id = p.registration_id
      JOIN tournaments t ON t.id = r.tournament_id
      WHERE p.user_id = ? AND (t.status = 'published' OR r.status <> 'accepted')`, [userId]);
    await run(tx, "DELETE FROM tournaments WHERE owner_id = ? AND status = 'draft'", [userId]);
    await run(tx, 'DELETE FROM team_members WHERE user_id = ?', [userId]);
    for (const { id } of teams) {
      await run(tx, `
        DELETE r FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
        WHERE r.team_id = ? AND (t.status = 'published' OR r.status <> 'accepted')`, [id]);
      const { affectedRows } = await run(tx, `
        DELETE FROM teams WHERE id = ? AND NOT EXISTS (SELECT 1 FROM registrations r WHERE r.team_id = teams.id)`, [id]);
      // Drużyna z historią zostaje bez graczy, więc stary link nie może nikogo do niej wpuścić.
      if (affectedRows === 0) {
        await run(tx, 'UPDATE teams SET invite_token = ? WHERE id = ?', [randomBytes(16).toString('base64url'), id]);
      }
    }

    // Uwagi ze sporów to tekst napisany przez gracza.
    await run(tx, `
      UPDATE result_reports p JOIN stages s ON s.id = p.stage_id
      JOIN audit_log a ON a.tournament_id = s.tournament_id AND a.actor_id = ? AND a.action = 'dispute'
        AND JSON_UNQUOTE(JSON_EXTRACT(a.details, '$.note')) COLLATE utf8mb4_bin = p.note
      SET p.note = ?`, [userId, NOTE]);
    await run(tx, `
      UPDATE audit_log SET details = JSON_REPLACE(details, '$.note', ?)
      WHERE actor_id = ? AND action = 'dispute'`, [NOTE, userId]);

    await run(tx, 'UPDATE match_rooms SET call_side = NULL, call_by = NULL, call_note = NULL WHERE call_by = ?', [userId]);
    await run(tx, 'DELETE FROM tournament_judges WHERE user_id = ?', [userId]);
    await run(tx, 'DELETE FROM content_reports WHERE reporter_id = ?', [userId]);
    await run(tx, 'DELETE FROM organizer_requests WHERE user_id = ?', [userId]);
    await run(tx, 'DELETE FROM notifications WHERE user_id = ?', [userId]);
    await run(tx, 'DELETE FROM tournament_co_organizers WHERE user_id = ?', [userId]);
    // Obowiązujący ban zostaje celowo, bo inaczej wystarczyłoby założyć konto od nowa.
    await run(tx, 'DELETE FROM sessions WHERE user_id = ?', [userId]);
    const { affectedRows } = await run(tx, `
      DELETE FROM users WHERE id = ?
        AND NOT EXISTS (SELECT 1 FROM teams WHERE captain_id = users.id)
        AND NOT EXISTS (SELECT 1 FROM tournaments WHERE owner_id = users.id)
        AND NOT EXISTS (SELECT 1 FROM registration_players p WHERE p.user_id = users.id)
        AND NOT EXISTS (SELECT 1 FROM result_reports WHERE reported_by = users.id)
        AND NOT EXISTS (SELECT 1 FROM audit_log WHERE actor_id = users.id)`, [userId]);
    if (affectedRows === 0) {
      // Zastępczy identyfikator nie jest liczbą, więc nie pasuje do żadnego konta Steam.
      await run(tx, `
        UPDATE users SET steam_id = ?, nick = ?, avatar = NULL, is_organizer = FALSE, is_admin = FALSE WHERE id = ?`,
      [`x${String(userId).padStart(16, '0')}`, DELETED_NICK, userId]);
    }
  });
}
