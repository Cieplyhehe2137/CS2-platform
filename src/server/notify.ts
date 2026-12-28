import type { PoolConnection } from 'mysql2/promise';
import type { Match } from '../engine/index.ts';
import type { NoticeKind } from '../shared/api.ts';
import { seriesScore } from '../shared/play.ts';
import { rows, run } from './db.ts';

type Teams = Pick<Match, 'id' | 'teamA' | 'teamB'>;

/** Kto dostaje powiadomienie: składy z kapitanami, sami kapitanowie albo organizatorzy i sędziowie. */
export type Audience = { squads: number[] } | { captains: number[] } | 'everyone' | 'staff';

interface Subject {
  stageId?: number;
  match?: Teams;
  /** Zgłoszenie drużyny, gdy sprawa nie dotyczy meczu. */
  team?: number;
  at?: Date | null;
  /** Kto to zrobił, więc już wie. */
  except?: number;
}

const marks = (list: readonly unknown[]) => list.map(() => '?').join(', ');

async function audienceIds(tx: PoolConnection, tournamentId: number, audience: Audience): Promise<number[]> {
  if (audience === 'staff') {
    return (await rows<{ id: number }>(tx, `
      SELECT owner_id AS id FROM tournaments WHERE id = ?
      UNION SELECT user_id FROM tournament_co_organizers WHERE tournament_id = ?
      UNION SELECT user_id FROM tournament_judges WHERE tournament_id = ?`,
    [tournamentId, tournamentId, tournamentId])).map(({ id }) => id);
  }
  const ids = audience === 'everyone' ? null : 'squads' in audience ? audience.squads : audience.captains;
  if (ids?.length === 0) return [];
  const where = ids ? `r.id IN (${marks(ids)})` : "r.status = 'accepted'";
  const params = [tournamentId, ...ids ?? []];
  const captains = `SELECT t.captain_id AS id FROM registrations r JOIN teams t ON t.id = r.team_id
    JOIN users u ON u.id = t.captain_id WHERE r.tournament_id = ? AND ${where} AND u.steam_id NOT LIKE 'x%'`;
  if (ids && 'captains' in (audience as object)) return (await rows<{ id: number }>(tx, captains, params)).map(({ id }) => id);
  return (await rows<{ id: number }>(tx, `${captains}
    UNION SELECT p.user_id FROM registration_players p JOIN registrations r ON r.id = p.registration_id
    JOIN users u ON u.id = p.user_id WHERE r.tournament_id = ? AND ${where} AND u.steam_id NOT LIKE 'x%'`,
  [...params, ...params])).map(({ id }) => id);
}

/** Zapisuje powiadomienie na stronie. Nowsze zastępuje nieprzeczytane o tej samej sprawie. */
export async function notify(
  tx: PoolConnection, tournamentId: number, kind: NoticeKind, audience: Audience, subject: Subject = {},
): Promise<void> {
  const { stageId = null, match, team, at = null, except } = subject;
  const users = (await audienceIds(tx, tournamentId, audience)).filter((id) => id !== except);
  if (match && stageId) {
    await run(tx, 'DELETE FROM notifications WHERE stage_id = ? AND match_key = ? AND kind = ? AND read_at IS NULL', [stageId, match.id, kind]);
  } else if (users.length > 0 && kind !== 'announcement') {
    await run(tx, `DELETE FROM notifications WHERE tournament_id = ? AND kind = ? AND team_a <=> ? AND read_at IS NULL
      AND user_id IN (${marks(users)})`, [tournamentId, kind, team ?? null, ...users]);
  }
  if (users.length === 0) return;
  const teamA = match ? Number(match.teamA) : team ?? null;
  const teamB = match ? Number(match.teamB) : null;
  await run(tx, `INSERT INTO notifications (user_id, tournament_id, kind, stage_id, match_key, team_a, team_b, event_at)
    VALUES ${users.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
  users.flatMap((user) => [user, tournamentId, kind, stageId, match?.id ?? null, teamA, teamB, at]));
}

/** Nazwy drużyn są cudzym tekstem, więc nie mogą formatować wiadomości ani udawać linku. */
export const plain = (text: string) => text.replace(/[\\*_~`|<>[\]()#@:]/g, '\\$&');
/** Data, którą Discord pokazuje każdemu w jego strefie. */
export const discordDate = (date: Date, style: 'f' | 'R' = 'f') => `<t:${Math.floor(date.getTime() / 1000)}:${style}>`;

/** Dokłada linię do wysłania na Discorda, jeśli organizator podłączył kanał. */
export const tellDiscord = (tx: PoolConnection, tournamentId: number, line: string) =>
  run(tx, 'INSERT INTO discord_outbox (tournament_id, body) SELECT id, ? FROM tournaments WHERE id = ? AND discord_webhook IS NOT NULL',
    [line.slice(0, 1800), tournamentId]);

/** Nazwy po id zgłoszenia, pogrubione i gotowe do wiadomości. */
export async function boldNames(tx: PoolConnection, tournamentId: number): Promise<(id: string | number | null) => string> {
  const found = await rows<{ id: number; name: string }>(tx,
    'SELECT r.id, t.name FROM registrations r JOIN teams t ON t.id = r.team_id WHERE r.tournament_id = ?', [tournamentId]);
  const names = new Map(found.map(({ id, name }) => [String(id), `**${plain(name)}**`]));
  return (id) => names.get(String(id)) ?? '?';
}

export interface StageChange {
  id: number;
  position: number;
  isGroups: boolean;
  /** Drużyny, które zaczynają od tej fazy. */
  joiners: readonly string[];
  /** Null, gdy faza jeszcze nie ruszyła. */
  before: Match[] | null;
  after: Match[] | null;
}

function describeResult({ result, teamA, teamB, winner, loser }: Match, name: (id: string | null) => string): string {
  if (result?.kind !== 'played') return `Walkower: ${name(winner)} wygrywa z ${name(loser)}`;
  return `Wynik: ${name(teamA)} ${seriesScore(result)!.join(':')} ${name(teamB)}`;
}

/** Porównuje mecze sprzed zmiany i po niej: nowe pary, wyniki i start fazy. */
export async function reportChanges(
  tx: PoolConnection, tournamentId: number, changes: StageChange[], winner: string | null | undefined,
): Promise<void> {
  const lines: ((name: (id: string | number | null) => string) => string)[] = [];
  for (const { id: stageId, position, isGroups, joiners, before, after } of changes) {
    if (!after) continue;
    const known = new Map(before?.map((match) => [match.id, match]));
    const pairs = after.filter((match) => {
      const old = known.get(match.id);
      return match.status === 'ready' && (old?.teamA !== match.teamA || old.teamB !== match.teamB);
    });
    if (!before) {
      lines.push(() => (position === 1 ? '**Turniej wystartował.**' : `**Rusza faza ${position}.**`));
      // W grupach wszystkie mecze są gotowe od razu, więc każdy dostaje jedno powiadomienie zamiast kilkunastu.
      const paired = new Set(isGroups ? [] : pairs.flatMap(({ teamA, teamB }) => [teamA, teamB]));
      const teams = [...new Set(after.flatMap(({ teamA, teamB }) => [teamA, teamB]))].filter((team) => team !== null);
      const told = position > 1 ? teams.filter((team) => !joiners.includes(team)) : teams.filter((team) => !paired.has(team));
      await notify(tx, tournamentId, position > 1 ? 'advance' : 'start', { squads: told.map(Number) });
      if (joiners.length > 0) await notify(tx, tournamentId, 'enter', { squads: joiners.map(Number) });
    }
    for (const match of isGroups ? [] : pairs) {
      await notify(tx, tournamentId, 'opponent', { squads: [Number(match.teamA), Number(match.teamB)] }, { stageId, match });
      lines.push((name) => `Nowa para: ${name(match.teamA)} – ${name(match.teamB)}`);
    }
    for (const match of after) {
      const old = known.get(match.id);
      if (match.status !== 'finished' || JSON.stringify(old?.result) === JSON.stringify(match.result)) continue;
      const fixed = old?.status === 'finished' ? 'Poprawka. ' : '';
      lines.push((name) => fixed + describeResult(match, name));
    }
  }
  if (winner !== undefined) {
    lines.push((name) => (winner === null ? '**Koniec turnieju.**' : `**Koniec turnieju.** Wygrywa ${name(winner)}`));
  }
  if (lines.length === 0) return;
  const name = await boldNames(tx, tournamentId);
  for (const line of lines) await tellDiscord(tx, tournamentId, line(name));
}
