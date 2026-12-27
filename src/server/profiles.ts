import { Router } from 'express';
import type { Request } from 'express';
import type { MemberRole, TeamSummary } from '../shared/api.ts';
import { seriesScore } from '../shared/play.ts';
import { MIN_RANKED_MAPS, pointsFor, RANKING_MONTHS } from '../shared/ranking.ts';
import type {
  PastMatch, PastTournament, PlayerProfile, RankingEntry, RankingPeriod, Tally, TeamProfile,
} from '../shared/ranking.ts';
import { rating } from '../shared/stats.ts';
import type { PlayerStats } from '../shared/stats.ts';
import type { TournamentStatus } from '../shared/tournament.ts';
import { ACTIVE_BAN } from './admin.ts';
import { rows } from './db.ts';
import type { Db } from './db.ts';
import { HttpError, idParam } from './http.ts';
import { loadOutcomes } from './outcomes.ts';
import { mapRecord, mergeLines, totals } from './stats-api.ts';
import type { FullRow } from './stats-api.ts';
import { SELECT_TEAM, summary, teamsOf } from './teams.ts';
import type { TeamRow } from './teams.ts';
import { invalid } from './tournament-access.ts';

const SHOWN = 100;
const SHOWN_MATCHES = 10;
/** Bez kont usuniętych i osób z banem. */
const LISTED = `u.steam_id NOT LIKE 'x%' AND NOT EXISTS (SELECT 1 FROM bans b WHERE b.steam_id = u.steam_id AND ${ACTIVE_BAN})`;

interface Entry {
  registrationId: number;
  tournamentId: number;
  teamId: number;
  role: MemberRole | null;
  slug: string;
  name: string;
  status: TournamentStatus;
  startsAt: Date;
  ranked: number;
}

type Points = Omit<RankingEntry, 'name' | 'short' | 'image' | 'position'>;

function periodParam({ query: { period = 'year' } }: Request): RankingPeriod {
  if (period !== 'year' && period !== 'all') throw invalid('Nieznany okres rankingu.');
  return period;
}

/** Turnieje, które liczą się do rankingu, razem z wynikami. */
async function rankedOutcomes(db: Db, period: RankingPeriod) {
  const found = await rows<{ id: number }>(db, `
    SELECT id FROM tournaments WHERE status = 'finished' AND hidden_reason IS NULL AND ranked
    ${period === 'year' ? `AND finished_at > UTC_TIMESTAMP() - INTERVAL ${RANKING_MONTHS} MONTH` : ''}`);
  return loadOutcomes(db, found.map(({ id }) => id));
}

/** Sumuje punkty po drużynie albo graczu; `owners` mówi, komu przypada wynik zgłoszenia. */
async function sumPoints(db: Db, period: RankingPeriod, of: 'teams' | 'players'): Promise<(Points & { position: number })[]> {
  const outcomes = await rankedOutcomes(db, period);
  if (outcomes.size === 0) return [];
  const ids = [...outcomes.keys()];
  const marks = ids.map(() => '?').join();
  const owners = await rows<{ id: number; registrationId: number; tournamentId: number }>(db, of === 'teams'
    ? `SELECT team_id AS id, id AS registrationId, tournament_id AS tournamentId FROM registrations WHERE tournament_id IN (${marks})`
    : `SELECT p.user_id AS id, p.registration_id AS registrationId, p.tournament_id AS tournamentId
       FROM registration_players p JOIN users u ON u.id = p.user_id
       WHERE p.role = 'player' AND ${LISTED} AND p.tournament_id IN (${marks})`, ids);
  const sums = new Map<number, Points>();
  for (const { id, registrationId, tournamentId } of owners) {
    const { teams, results } = outcomes.get(tournamentId)!;
    const result = results.get(registrationId);
    if (!result?.place) continue;
    const { place, won, lost } = result;
    const sum = sums.get(id) ?? { id, points: 0, tournaments: 0, titles: 0, won: 0, lost: 0 };
    sums.set(id, {
      id,
      points: sum.points + pointsFor(place, teams, won),
      tournaments: sum.tournaments + 1,
      titles: sum.titles + (place.to === 1 ? 1 : 0),
      won: sum.won + won,
      lost: sum.lost + lost,
    });
  }
  const sorted = [...sums.values()].filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points || b.titles - a.titles || b.won - a.won || a.lost - b.lost || a.id - b.id);
  return sorted.map((entry) => ({ ...entry, position: sorted.findIndex(({ points }) => points === entry.points) + 1 }));
}

async function positionOf(db: Db, of: 'teams' | 'players', id: number) {
  const found = (await sumPoints(db, 'year', of)).find((entry) => entry.id === id);
  return found ? { position: found.position, points: found.points } : null;
}

async function teamsById(db: Db, ids: readonly number[]): Promise<Map<number, TeamSummary>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const found = await rows<TeamRow>(db, `${SELECT_TEAM} WHERE t.id IN (${unique.map(() => '?').join()})`, unique);
  return new Map(found.map((team) => [team.id, summary(team)]));
}

/** Turnieje drużyny albo gracza, od najnowszego, z ich wynikami. */
async function loadHistory(db: Db, of: 'team' | 'player', id: number) {
  const entries = await rows<Entry>(db, `
    SELECT r.id AS registrationId, r.tournament_id AS tournamentId, r.team_id AS teamId,
           ${of === 'player' ? 'p.role' : 'NULL'} AS role, t.slug, t.name, t.status, t.starts_at AS startsAt, t.ranked
    FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
    ${of === 'player' ? 'JOIN registration_players p ON p.registration_id = r.id' : ''}
    WHERE ${of === 'player' ? 'p.user_id' : 'r.team_id'} = ? AND r.status = 'accepted' AND t.status <> 'draft' AND t.hidden_reason IS NULL
    ORDER BY t.starts_at DESC, t.id DESC`, [id]);
  const started = entries.filter(({ status }) => status !== 'published');
  const outcomes = await loadOutcomes(db, started.map(({ tournamentId }) => tournamentId));
  const teams = await teamsById(db, entries.map(({ teamId }) => teamId));
  const history = entries.map(({ registrationId, tournamentId, teamId, role, slug, name, status, startsAt, ranked }): PastTournament => {
    const outcome = outcomes.get(tournamentId);
    const result = outcome?.results.get(registrationId);
    const { place = null, won = 0, lost = 0 } = result ?? {};
    return {
      slug, name, status, startsAt: startsAt.toISOString(), ranked: ranked === 1, team: teams.get(teamId)!, role,
      teams: result ? outcome!.teams : null, place, won, lost,
      points: place && ranked === 1 && role !== 'substitute' ? pointsFor(place, outcome!.teams, won) : 0,
    };
  });
  // Rezerwowy nie grał, więc wyniki drużyny nie są jego dorobkiem.
  const own = history.filter((entry) => entry.teams !== null && entry.role !== 'substitute');
  const sum = (value: (entry: PastTournament) => number) => own.reduce((total, entry) => total + value(entry), 0);
  const record: Tally = {
    tournaments: own.length, titles: sum(({ place }) => (place?.to === 1 ? 1 : 0)), won: sum(({ won }) => won), lost: sum(({ lost }) => lost),
  };
  return { entries: started, outcomes, history, record };
}

/** Rankingi oraz profile graczy i drużyn. Wszystko jest wyliczane z turniejów, nic nie jest tu zapisywane. */
export function profilesRouter(db: Db): Router {
  const router = Router();

  router.get('/rankings/teams', async (req, res) => {
    const found = (await sumPoints(db, periodParam(req), 'teams')).slice(0, SHOWN);
    const teams = await teamsById(db, found.map(({ id }) => id));
    res.json(found.map((entry): RankingEntry => {
      const { name, tag, logoUrl } = teams.get(entry.id)!;
      return { ...entry, name, short: tag, image: logoUrl };
    }));
  });

  router.get('/rankings/players', async (req, res) => {
    const found = (await sumPoints(db, periodParam(req), 'players')).slice(0, SHOWN);
    const people = new Map((found.length === 0 ? [] : await rows<{ id: number; nick: string; avatar: string | null }>(db,
      `SELECT id, nick, avatar FROM users WHERE id IN (${found.map(() => '?').join()})`, found.map(({ id }) => id)))
      .map((person) => [person.id, person]));
    res.json(found.map((entry): RankingEntry => {
      const { nick, avatar } = people.get(entry.id)!;
      return { ...entry, name: nick, short: nick, image: avatar };
    }));
  });

  router.get('/rankings/stats', async (req, res) => {
    const outcomes = await rankedOutcomes(db, periodParam(req));
    const lines = mergeLines(totals([...outcomes.values()].flatMap(({ maps }) => maps)))
      .filter(({ maps }) => maps >= MIN_RANKED_MAPS);
    const people = new Map((lines.length === 0 ? [] : await rows<{ id: number; nick: string }>(db,
      `SELECT u.id, u.nick FROM users u WHERE ${LISTED} AND u.id IN (${lines.map(() => '?').join()})`, lines.map(({ id }) => id)))
      .map(({ id, nick }) => [id, nick]));
    res.json(lines.flatMap((line): PlayerStats[] => (people.has(line.id) ? [{ ...line, nick: people.get(line.id)! }] : []))
      .sort((a, b) => rating(b) - rating(a)).slice(0, SHOWN));
  });

  router.get('/teams/:id/profile', async (req, res) => {
    const id = idParam(req, 'id');
    if ((await rows(db, 'SELECT id FROM teams WHERE id = ?', [id])).length === 0) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiej drużyny.');
    const { entries, outcomes, history, record } = await loadHistory(db, 'team', id);
    const played = entries.flatMap(({ registrationId, tournamentId, slug, name }) => {
      const own = String(registrationId);
      return (outcomes.get(tournamentId)?.matches ?? [])
        .filter(({ teamA, teamB }) => teamA === own || teamB === own)
        .map((match) => ({ match, own, tournament: { slug, name }, opponent: Number(match.teamA === own ? match.teamB : match.teamA) }));
    }).slice(0, SHOWN_MATCHES);
    const opponents = played.length === 0 ? [] : await rows<{ id: number; teamId: number }>(db,
      `SELECT id, team_id AS teamId FROM registrations WHERE id IN (${played.map(() => '?').join()})`, played.map(({ opponent }) => opponent));
    const teams = await teamsById(db, opponents.map(({ teamId }) => teamId));
    const teamOf = new Map(opponents.map((entry) => [entry.id, teams.get(entry.teamId)]));
    const matches = played.map(({ match, own, tournament, opponent }): PastMatch => {
      const score = seriesScore(match.result);
      return {
        tournament, opponent: teamOf.get(opponent) ?? null, won: match.winner === own,
        score: score && (match.teamA === own ? score : [score[1], score[0]]),
      };
    });
    res.json({ ranking: await positionOf(db, 'teams', id), record, history, matches } satisfies TeamProfile);
  });

  router.get('/players/:id', async (req, res) => {
    const id = idParam(req, 'id');
    const [player] = await rows<{ id: number; nick: string; avatar: string | null; steamId: string }>(db,
      "SELECT id, nick, avatar, steam_id AS steamId FROM users WHERE id = ? AND steam_id NOT LIKE 'x%'", [id]);
    if (!player) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego gracza.');
    const { outcomes, history, record } = await loadHistory(db, 'player', id);
    const maps: FullRow[] = [...outcomes.values()].flatMap((outcome) => outcome.maps)
      .flatMap((map) => {
        const own = map.players.filter((line) => line.id === id);
        return own.length > 0 ? [{ ...map, players: own }] : [];
      });
    const [line] = mergeLines(totals(maps));
    res.json({
      ...player,
      teams: (await teamsOf(db, id)).map(({ isCaptain: _, ...team }) => team),
      ranking: await positionOf(db, 'players', id),
      record, history,
      stats: line ? { ...line, nick: player.nick } : null,
      maps: mapRecord(maps, ({ players }) => players[0]!.side === 'A'),
    } satisfies PlayerProfile);
  });

  return router;
}
