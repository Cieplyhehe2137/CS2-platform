import type { PoolConnection } from 'mysql2/promise';
import {
  bracketPodium, createDoubleElimination, createGroupBrackets, createGroups, createSingleElimination, createSwiss, doubleEliminationMatches, groupBracketMatches, groupBracketStandings,
  groupMatches, groupStandings,
  isBracket, isQualifierFinished,
  matchesQualifier, proposeSwissRound, qualifiedTeams, setDoubleEliminationWithdrawal, setGroupBracketsWithdrawal,
  setGroupsWithdrawal, setSingleEliminationWithdrawal, setSwissWithdrawal, singleEliminationMatches, swissMatches, swissStandings,
  updateDoubleElimination, updateGroupBrackets, updateGroups, updateSingleElimination, updateSwiss,
} from '../engine/index.ts';
import type {
  BracketMatch, BracketState, GroupMatch, Match, MatchAction, MatchResult, QualifierState, Side,
} from '../engine/index.ts';
import type { ReportView, StageView, StandingView } from '../shared/play.ts';
import { splitByStage } from '../shared/tournament.ts';
import type { StageConfig, Tournament } from '../shared/tournament.ts';
import { readVeto } from '../shared/veto.ts';
import type { Veto, VetoMove } from '../shared/veto.ts';
import { gameView } from './game-score.ts';
import type { GameMap } from './game-score.ts';
import { fromJson, rows, run } from './db.ts';
import type { Queryable } from './db.ts';
import { HttpError } from './http.ts';
import { reportChanges } from './notify.ts';
import { isShown, loadStatsRows } from './player-stats.ts';

/** W stanie silnika drużyna to id zgłoszenia zapisane jako tekst. */
export type StageState = QualifierState | BracketState;

export interface Stage {
  id: number;
  position: number;
  config: StageConfig;
  state: StageState | null;
  /** Drużyny, które zaczynają turniej dopiero od tej fazy. */
  joiners: string[];
}

export interface OpenReport {
  id: number;
  stageId: number;
  matchKey: string;
  side: Side;
  result: MatchResult;
  status: 'pending' | 'disputed';
  note: string;
}

export async function loadStages(db: Queryable, tournamentId: number): Promise<Stage[]> {
  const found = await rows<{ id: number; position: number; format: string; config: object; state: StageState | null }>(
    db, 'SELECT id, position, format, config, state FROM stages WHERE tournament_id = ? ORDER BY position', [tournamentId],
  );
  const stages = found.map(({ format, config, state, ...stage }): Stage => ({
    ...stage, config: { format, ...fromJson(config) } as StageConfig, state: fromJson(state), joiners: [],
  }));
  if (stages.every(({ config }) => !config.joining)) return stages;
  const accepted = await rows<{ id: number }>(db, `
    SELECT id FROM registrations WHERE tournament_id = ? AND status = 'accepted' ORDER BY seed, id`, [tournamentId]);
  const split = splitByStage(stages.map(({ config }) => config), accepted.map(({ id }) => String(id)));
  return stages.map((stage, index) => (index === 0 ? stage : { ...stage, joiners: split[index]! }));
}

export function createStage(config: StageConfig, teams: string[]): StageState {
  switch (config.format) {
    case 'swiss': return createSwiss({ ...config, teams });
    case 'groups': return createGroups({ ...config, teams });
    case 'group_brackets': return createGroupBrackets({ ...config, teams });
    case 'single_elimination': return createSingleElimination({ ...config, teams });
    case 'double_elimination': return createDoubleElimination({ ...config, teams });
  }
}

export function matchesOf(state: StageState): (Match & Partial<Pick<GroupMatch, 'group'> & Pick<BracketMatch, 'bracket'>>)[] {
  switch (state.format) {
    case 'swiss': return swissMatches(state);
    case 'groups': return groupMatches(state);
    case 'group_brackets': return groupBracketMatches(state);
    case 'single_elimination': return singleEliminationMatches(state);
    case 'double_elimination': return doubleEliminationMatches(state);
  }
}

export function updateState(state: StageState, key: string, action: MatchAction): StageState {
  switch (state.format) {
    case 'swiss': return updateSwiss(state, key, action);
    case 'groups': return updateGroups(state, key, action);
    case 'group_brackets': return updateGroupBrackets(state, key, action);
    case 'single_elimination': return updateSingleElimination(state, key, action);
    case 'double_elimination': return updateDoubleElimination(state, key, action);
  }
}

export function withdrawIn(state: StageState, team: string, out: boolean): StageState {
  switch (state.format) {
    case 'swiss': return setSwissWithdrawal(state, team, out);
    case 'groups': return setGroupsWithdrawal(state, team, out);
    case 'group_brackets': return setGroupBracketsWithdrawal(state, team, out);
    case 'single_elimination': return setSingleEliminationWithdrawal(state, team, out);
    case 'double_elimination': return setDoubleEliminationWithdrawal(state, team, out);
  }
}

export const isStageFinished = (state: StageState) =>
  isBracket(state) ? bracketPodium(state).finished : isQualifierFinished(state);

function standingsOf(state: StageState): StandingView[] {
  if (state.format === 'swiss') {
    return swissStandings(state).map(({ team, wins, losses, buchholz, status }) =>
      ({ team: Number(team), wins, losses, buchholz, status, group: null, mapDiff: 0, roundDiff: 0 }));
  }
  if (state.format === 'groups') {
    return groupStandings(state).map(({ team, wins, losses, status, group, mapDiff, roundDiff }) =>
      ({ team: Number(team), wins, losses, buchholz: 0, status, group, mapDiff, roundDiff }));
  }
  if (state.format === 'group_brackets') {
    return groupBracketStandings(state).map(({ team, wins, losses, status, group, place }) =>
      ({ team: Number(team), wins, losses, buchholz: 0, status, group, mapDiff: 0, roundDiff: 0, place }));
  }
  return [];
}

/** Czy po zmianie fazy zostaje ta sama kolejność awansujących, z której wzięło się rozstawienie następnej. */
const sameSeeds = (before: StageState, after: QualifierState, next: StageConfig) =>
  !isBracket(before) && isQualifierFinished(before)
  && qualifiedTeams(before, next).join() === qualifiedTeams(after, next).join();

export async function openReports(db: Queryable, stageId: number): Promise<OpenReport[]> {
  const found = await rows<OpenReport>(db, `
    SELECT id, stage_id AS stageId, match_key AS matchKey, side, result, status, note
    FROM result_reports WHERE stage_id = ? AND status IN ('pending', 'disputed')`, [stageId]);
  return found.map((report) => ({ ...report, result: fromJson(report.result) }));
}

export interface SavedVeto {
  matchKey: string;
  teamA: number;
  teamB: number;
  moves: VetoMove[];
}

export async function loadVetoes(db: Queryable, stageId: number): Promise<SavedVeto[]> {
  const found = await rows<SavedVeto>(db, `
    SELECT match_key AS matchKey, team_a AS teamA, team_b AS teamB, moves
    FROM match_vetoes WHERE stage_id = ?`, [stageId]);
  return found.map((veto) => ({ ...veto, moves: fromJson(veto.moves) }));
}

export interface Room {
  matchKey: string;
  teamA: number;
  teamB: number;
  readyA: number;
  readyB: number;
  address: string | null;
  password: string | null;
  streamUrl: string | null;
  callSide: Side | null;
  callNote: string | null;
  proposalSide: Side | null;
  proposalAt: Date | null;
}

export const loadRooms = (db: Queryable, stageId: number): Promise<Room[]> => rows<Room>(db, `
  SELECT match_key AS matchKey, team_a AS teamA, team_b AS teamB, ready_a AS readyA, ready_b AS readyB,
         server_address AS address, server_password AS password, stream_url AS streamUrl,
         call_side AS callSide, call_note AS callNote, proposal_side AS proposalSide, proposal_at AS proposalAt
  FROM match_rooms WHERE stage_id = ?`, [stageId]);

/** Mecz wczytany na serwer CS2. */
export interface Game {
  id: number;
  matchKey: string;
  teamA: number;
  teamB: number;
  serverId: number;
  phase: 'loading' | 'loaded' | 'live' | 'ended';
  paused: number;
  maps: GameMap[];
}

export async function loadGames(db: Queryable, stageId: number): Promise<Game[]> {
  const found = await rows<Game>(db, `
    SELECT id, match_key AS matchKey, team_a AS teamA, team_b AS teamB, server_id AS serverId, phase, paused, maps
    FROM server_matches WHERE stage_id = ?`, [stageId]);
  return found.map((game) => ({ ...game, maps: fromJson(game.maps) }));
}

/** Zaczyna drużyna wyżej rozstawiona. Mecz bez ruchów ma veto tylko, dopóki da się je rozegrać. */
export function vetoOf(state: StageState, match: Match, pool: string[] | null, moves: VetoMove[] | undefined): Veto | null {
  const { teamA, teamB } = match;
  if (!pool || teamA === null || teamB === null || (!moves && match.status !== 'ready')) return null;
  const first = state.teams.indexOf(teamA) < state.teams.indexOf(teamB) ? 'A' : 'B';
  return readVeto(match.bestOf, pool, first, moves ?? []);
}

/**
 * Zapisuje nowy stan fazy i sprząta to, co przestało być aktualne: nietknięte następne fazy
 * po zmianie awansujących lub ich kolejności, terminy usuniętych meczów, veta i dane meczów z innymi drużynami, wezwania zakończonych i zgłoszenia rozstrzygniętych.
 */
export async function saveState(
  tx: PoolConnection, tournamentId: number, stages: Stage[], changed: Stage, state: StageState,
): Promise<void> {
  const next = stages.map((stage) => ({ ...stage, state: stage.id === changed.id ? state : stage.state }));
  const later = next.filter((stage) => stage.position > changed.position);
  const [following] = later;
  if (!isBracket(state) && following?.state) {
    const started = later.some((stage) => stage.state && Object.keys(stage.state.records).length > 0);
    const matching = matchesQualifier(state, following.state, following.joiners);
    if (started && !matching) {
      throw new HttpError(409, 'NEXT_STAGE_STARTED', 'Ta zmiana wpływa na awans, a następna faza już ruszyła. Najpierw zresetuj jej mecze.');
    }
    if (!matching || (!started && !sameSeeds(changed.state!, state, following.config))) {
      for (const stage of later) stage.state = null;
    }
  }

  for (const stage of next) {
    await run(tx, 'UPDATE stages SET state = ? WHERE id = ?',
      [stage.state && JSON.stringify(stage.state), stage.id]);
    const matches = new Map((stage.state ? matchesOf(stage.state) : []).map((match) => [match.id, match]));
    const scheduled = await rows<{ matchKey: string }>(
      tx, 'SELECT match_key AS matchKey FROM match_schedule WHERE stage_id = ?', [stage.id]);
    for (const { matchKey } of scheduled) {
      if (!matches.has(matchKey)) {
        await run(tx, 'DELETE FROM match_schedule WHERE stage_id = ? AND match_key = ?', [stage.id, matchKey]);
      }
    }
    const changed = ({ matchKey, teamA, teamB }: { matchKey: string; teamA: number; teamB: number }) => {
      const match = matches.get(matchKey);
      return match?.teamA !== String(teamA) || match.teamB !== String(teamB);
    };
    for (const { matchKey } of (await loadVetoes(tx, stage.id)).filter(changed)) {
      await run(tx, 'DELETE FROM match_vetoes WHERE stage_id = ? AND match_key = ?', [stage.id, matchKey]);
    }
    for (const room of await loadRooms(tx, stage.id)) {
      if (changed(room)) {
        await run(tx, 'DELETE FROM match_rooms WHERE stage_id = ? AND match_key = ?', [stage.id, room.matchKey]);
        continue;
      }
      const status = matches.get(room.matchKey)?.status;
      if (room.callSide && status === 'finished') {
        await run(tx, `UPDATE match_rooms SET call_side = NULL, call_by = NULL, call_note = NULL
          WHERE stage_id = ? AND match_key = ?`, [stage.id, room.matchKey]);
      }
      if (room.proposalSide && status !== 'ready') {
        await run(tx, `UPDATE match_rooms SET proposal_side = NULL, proposal_at = NULL
          WHERE stage_id = ? AND match_key = ?`, [stage.id, room.matchKey]);
      }
    }
    for (const { id } of (await loadGames(tx, stage.id)).filter(changed)) {
      await run(tx, 'DELETE FROM server_matches WHERE id = ?', [id]);
    }
    const stats = await rows<{ matchKey: string; teamA: number; teamB: number }>(tx, `
      SELECT DISTINCT match_key AS matchKey, team_a AS teamA, team_b AS teamB FROM map_stats WHERE stage_id = ?`, [stage.id]);
    for (const { matchKey } of stats.filter(changed)) {
      await run(tx, 'DELETE FROM map_stats WHERE stage_id = ? AND match_key = ?', [stage.id, matchKey]);
    }
    for (const report of await openReports(tx, stage.id)) {
      if (matches.get(report.matchKey)?.status !== 'live') {
        await run(tx, "UPDATE result_reports SET status = 'superseded' WHERE id = ?", [report.id]);
      }
    }
  }
  const finished = next.every((stage) => stage.state !== null && isStageFinished(stage.state));
  // Korekta po końcu nie zmienia daty; kasuje ją dopiero powrót do gry.
  await run(tx, `UPDATE tournaments SET status = ?, finished_at = ${finished ? 'IFNULL(finished_at, UTC_TIMESTAMP())' : 'NULL'}
    WHERE id = ?`, [finished ? 'finished' : 'running', tournamentId]);

  const wasFinished = stages.every((stage) => stage.state !== null && isStageFinished(stage.state));
  const winner = finished && !wasFinished ? winnerOf(next.at(-1)) : undefined;
  await reportChanges(tx, tournamentId, next.map((stage, index) => {
    const before = stages[index]!.state;
    return {
      id: stage.id, position: stage.position, isGroups: stage.config.format === 'groups', joiners: stage.joiners,
      before: before && matchesOf(before), after: stage.state && matchesOf(stage.state),
    };
  }), winner == null ? winner : String(winner));
}

/** Zwycięzca turnieju z jego ostatniej fazy; null, gdy nie ma jednego. */
export function winnerOf(last: Stage | undefined): number | null {
  if (!last?.state || !isStageFinished(last.state)) return null;
  if (isBracket(last.state)) {
    const { first } = bracketPodium(last.state);
    return first === null ? null : Number(first);
  }
  const [first] = qualifiedTeams(last.state);
  const { config } = last;
  return (config.format === 'groups' || config.format === 'group_brackets') && config.groups * config.advance === 1 && first ? Number(first) : null;
}

export async function playView(db: Queryable, stages: Stage[], mapPool: string[] | null, viewer: {
  canManage: boolean;
  captainDates: boolean;
  isJudge: boolean;
  /** Zgłoszenia, w których oglądający gra albo jest kapitanem. */
  own: ReadonlySet<string>;
  viewerId: number | null;
  /** Kapitan każdego zgłoszenia. */
  captains: Map<number, number | undefined>;
}): Promise<{ view: Pick<Tournament, 'play' | 'proposal' | 'nextSeeds' | 'arrangement'>; withdrawn: Set<number> }> {
  const id = (team: string | null) => (team === null ? null : Number(team));
  const isMine = (team: string | null) =>
    team !== null && viewer.viewerId !== null && viewer.captains.get(Number(team)) === viewer.viewerId;
  const play: StageView[] = [];
  const withdrawn = new Set<number>();
  let proposal: Tournament['proposal'] = null;
  let nextSeeds: Tournament['nextSeeds'] = null;
  let arrangement: Tournament['arrangement'] = null;

  for (const { id: stageId, position, state } of stages) {
    if (!state) continue;
    // Późniejsza faza ma pierwszeństwo, bo tylko w niej można cofnąć wycofanie.
    for (const team of state.teams) {
      if (state.withdrawn.includes(team)) withdrawn.add(Number(team));
      else withdrawn.delete(Number(team));
    }
    const [schedule, reports, vetoes, rooms, games, stats] = await Promise.all([
      rows<{ matchKey: string; scheduledAt: Date }>(db,
        'SELECT match_key AS matchKey, scheduled_at AS scheduledAt FROM match_schedule WHERE stage_id = ?', [stageId]),
      openReports(db, stageId),
      mapPool ? loadVetoes(db, stageId) : [],
      loadRooms(db, stageId),
      loadGames(db, stageId),
      loadStatsRows(db, stageId),
    ]);
    const matches = matchesOf(state);
    play.push({
      position,
      format: state.format,
      standings: standingsOf(state),
      matches: matches.map((match) => {
        const mySide = isMine(match.teamA) ? 'A' : isMine(match.teamB) ? 'B' : null;
        const involved = [match.teamA, match.teamB].some((team) => team !== null && viewer.own.has(team));
        const canJudge = viewer.canManage || (viewer.isJudge && !involved);
        const room = rooms.find((candidate) => candidate.matchKey === match.id);
        const over = match.status === 'finished';
        const veto = vetoOf(state, match, mapPool, vetoes.find((entry) => entry.matchKey === match.id)?.moves);
        const game = over ? undefined : games.find((entry) => entry.matchKey === match.id);
        const report = canJudge || mySide
          ? reports.find((candidate) => candidate.matchKey === match.id) : undefined;
        const reportView: ReportView | null = report ? {
          id: report.id, side: report.side, result: report.result, disputed: report.status === 'disputed', note: report.note,
        } : null;
        return {
          key: match.id,
          round: match.round,
          position: match.position,
          group: match.group ?? null,
          bracket: match.bracket ?? null,
          bestOf: match.bestOf,
          teamA: id(match.teamA),
          teamB: id(match.teamB),
          status: match.status,
          result: match.result,
          winner: id(match.winner),
          automatic: match.automatic,
          scheduledAt: schedule.find((entry) => entry.matchKey === match.id)?.scheduledAt.toISOString() ?? null,
          canPropose: viewer.captainDates && mySide !== null && match.status === 'ready',
          proposal: room?.proposalSide && room.proposalAt && match.status === 'ready' && (canJudge || involved)
            ? { side: room.proposalSide, scheduledAt: room.proposalAt.toISOString() } : null,
          mySide,
          canJudge,
          involved,
          room: {
            readyA: room?.readyA === 1,
            readyB: room?.readyB === 1,
            streamUrl: room?.streamUrl ?? null,
            server: room?.address && !over && (canJudge || involved)
              ? { address: room.address, password: room.password ?? '' } : null,
            call: room?.callSide && !over && (canJudge || mySide)
              ? { side: room.callSide, note: room.callNote ?? '' } : null,
          },
          report: reportView,
          veto,
          game: game ? gameView(game, veto?.maps.map((entry) => entry.map) ?? [], canJudge) : null,
          hasStats: stats.some((row) => isShown(match, row)),
        };
      }),
    });

    if (viewer.canManage) {
      const locked = new Set([
        ...Object.values(state.records).flatMap(({ teamA, teamB }) => [Number(teamA), Number(teamB)]),
        ...games.flatMap(({ teamA, teamB }) => [teamA, teamB]),
      ]);
      const teams = state.teams.map(Number);
      // Liczy się tylko ostatnia faza, bo wcześniejsze są już rozegrane.
      arrangement = state.format !== 'swiss' && teams.filter((team) => !locked.has(team)).length > 1
        ? { stage: position, teams, locked: teams.filter((team) => locked.has(team)) } : null;
    }
    if (viewer.canManage && !isBracket(state)) {
      if (!isQualifierFinished(state)) {
        if (state.format === 'swiss' && matches.every((match) => match.status === 'finished')) {
          const { pairs, rematches } = proposeSwissRound(state);
          const ids = ([a, b]: [string, string]): [number, number] => [Number(a), Number(b)];
          proposal = { round: state.rounds.length + 1, pairs: pairs.map(ids), rematches: rematches.map(ids) };
        }
      } else {
        const next = stages.find((stage) => stage.position === position + 1);
        if (next && !next.state) nextSeeds = [...next.joiners, ...qualifiedTeams(state, next.config)].map(Number);
      }
    }
  }
  return { view: { play, proposal, nextSeeds, arrangement }, withdrawn };
}
