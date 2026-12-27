import type { PoolConnection } from 'mysql2/promise';
import { MAX_PLAYERS } from '../shared/api.ts';
import type { MemberRole } from '../shared/api.ts';
import type { RegistrationStatus } from '../shared/tournament.ts';
import { assertNotBanned } from './admin.ts';
import type { User } from './auth.ts';
import { rows, run } from './db.ts';
import { HttpError } from './http.ts';
import { notify } from './notify.ts';
import type { TournamentRow } from './tournament-access.ts';

/** Kopiuje obecny skład drużyny do zgłoszenia. Wymaga blokady turnieju. */
export async function copyRoster(tx: PoolConnection, tournamentId: number, registrationId: number, teamId: number) {
  const members = await rows<{ userId: number; nick: string; role: MemberRole; otherTeam: string | null }>(tx, `
    SELECT m.user_id AS userId, u.nick, m.role,
      (SELECT t.name FROM registration_players p
       JOIN registrations r ON r.id = p.registration_id JOIN teams t ON t.id = r.team_id
       WHERE p.tournament_id = ? AND p.user_id = m.user_id AND p.registration_id <> ?) AS otherTeam
    FROM team_members m JOIN users u ON u.id = m.user_id WHERE m.team_id = ?`,
  [tournamentId, registrationId, teamId]);
  if (members.filter((member) => member.role === 'player').length < MAX_PLAYERS) {
    throw new HttpError(409, 'TEAM_INCOMPLETE', `Do zgłoszenia potrzeba ${MAX_PLAYERS} graczy w składzie, nie licząc rezerwowych.`);
  }
  const taken = members.find((member) => member.otherTeam !== null);
  if (taken) {
    throw new HttpError(409, 'PLAYER_TAKEN', `${taken.nick} gra już w tym turnieju w drużynie ${taken.otherTeam}.`);
  }
  await assertNotBanned(tx, members.map((member) => member.userId));
  await run(tx, 'DELETE FROM registration_players WHERE registration_id = ?', [registrationId]);
  for (const { userId, role } of members) {
    await run(tx, `INSERT INTO registration_players (registration_id, tournament_id, user_id, role)
      VALUES (?, ?, ?, ?)`, [registrationId, tournamentId, userId, role]);
  }
}

/** Przyjmuje zgłoszenie na koniec rozstawienia. Wymaga blokady turnieju. */
export async function accept(tx: PoolConnection, { id, acceptedTeams, maxTeams }: TournamentRow, registration: {
  id: number; teamId: number; status: RegistrationStatus;
}, actor: User) {
  if (acceptedTeams >= maxTeams) {
    throw new HttpError(409, 'TOURNAMENT_FULL', `Wszystkie miejsca (${maxTeams}) są zajęte.`);
  }
  if (registration.status === 'rejected') await copyRoster(tx, id, registration.id, registration.teamId);
  const players = await rows<{ userId: number }>(tx,
    'SELECT user_id AS userId FROM registration_players WHERE registration_id = ?', [registration.id]);
  await assertNotBanned(tx, players.map((player) => player.userId));
  // Bez COALESCE w SQL: MariaDB zwraca wtedy tekst i dodawanie skleja cyfry.
  const [last] = await rows<{ seed: number | null }>(tx,
    'SELECT MAX(seed) AS seed FROM registrations WHERE tournament_id = ?', [id]);
  await run(tx, "UPDATE registrations SET status = 'accepted', seed = ? WHERE id = ?",
    [(last!.seed ?? 0) + 1, registration.id]);
  await notify(tx, id, 'accepted', { captains: [registration.id] }, { team: registration.id, except: actor.id });
}

/** Przyjmuje drużynę wskazaną przez organizatora, także gdy czekała na decyzję albo została odrzucona. */
export async function admitTeam(tx: PoolConnection, tournament: TournamentRow, teamId: number, actor: User) {
  const [team] = await rows(tx, 'SELECT id FROM teams WHERE id = ?', [teamId]);
  if (!team) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiej drużyny.');
  const [existing] = await rows<{ id: number; status: RegistrationStatus }>(tx,
    'SELECT id, status FROM registrations WHERE tournament_id = ? AND team_id = ?', [tournament.id, teamId]);
  if (existing?.status === 'accepted') throw new HttpError(409, 'ALREADY_REGISTERED', 'Ta drużyna jest już w turnieju.');
  if (existing) {
    // Odrzuconej skład kopiuje samo przyjęcie.
    if (existing.status === 'pending') await copyRoster(tx, tournament.id, existing.id, teamId);
    return accept(tx, tournament, { ...existing, teamId }, actor);
  }
  const { insertId } = await run(tx, 'INSERT INTO registrations (tournament_id, team_id) VALUES (?, ?)', [tournament.id, teamId]);
  await copyRoster(tx, tournament.id, insertId, teamId);
  await accept(tx, tournament, { id: insertId, teamId, status: 'pending' }, actor);
}
