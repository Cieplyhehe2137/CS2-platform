import type { PoolConnection } from 'mysql2/promise';
import {
  isSwissFinished, playoffsMatchSwiss, proposeSwissRound, qualifiedTeams, singleEliminationMatches,
  singleEliminationPodium, swissMatches, swissStandings,
} from '../engine/index.ts';
import type { Match, MatchResult, Side, SingleEliminationState, SwissState } from '../engine/index.ts';
import type { ReportView, StageView } from '../shared/play.ts';
import type { StageConfig, Tournament } from '../shared/tournament.ts';
import { readVeto } from '../shared/veto.ts';
import type { Veto, VetoMove } from '../shared/veto.ts';
import { fromJson, rows, run } from './db.ts';
import type { Queryable } from './db.ts';
import { HttpError } from './http.ts';

/** W stanie silnika drużyna to id zgłoszenia zapisane jako tekst. */
export type StageState = SwissState | SingleEliminationState;

export interface Stage {
  id: number;
  position: number;
  config: StageConfig;
  state: StageState | null;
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
  return found.map(({ format, config, state, ...stage }) => ({
    ...stage, config: { format, ...fromJson(config) } as StageConfig, state: fromJson(state),
  }));
}

export const matchesOf = (state: StageState): Match[] =>
  state.format === 'swiss' ? swissMatches(state) : singleEliminationMatches(state);

const isFinished = (state: StageState) =>
  state.format === 'swiss' ? isSwissFinished(state) : singleEliminationPodium(state).finished;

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

/** Zaczyna drużyna wyżej rozstawiona. Mecz bez ruchów ma veto tylko, dopóki da się je rozegrać. */
export function vetoOf(state: StageState, match: Match, pool: string[] | null, moves: VetoMove[] | undefined): Veto | null {
  const { teamA, teamB } = match;
  if (!pool || teamA === null || teamB === null || (!moves && match.status !== 'ready')) return null;
  const first = state.teams.indexOf(teamA) < state.teams.indexOf(teamB) ? 'A' : 'B';
  return readVeto(match.bestOf, pool, first, moves ?? []);
}

/**
 * Zapisuje nowy stan fazy i sprząta to, co przestało być aktualne: nietknięte playoffy
 * po zmianie awansujących, terminy usuniętych meczów, veta meczów z innymi drużynami i zgłoszenia rozstrzygniętych.
 */
export async function saveState(
  tx: PoolConnection, tournamentId: number, stages: Stage[], changed: Stage, state: StageState,
): Promise<void> {
  const next = stages.map((stage) => (stage.id === changed.id ? { ...stage, state } : stage));
  const [first, second] = next;
  if (first?.state?.format === 'swiss' && second?.state?.format === 'single_elimination'
    && !playoffsMatchSwiss(first.state, second.state)) {
    if (Object.keys(second.state.records).length > 0) {
      throw new HttpError(409, 'PLAYOFFS_STARTED', 'Ta zmiana wpływa na awans, a playoffy już ruszyły. Najpierw zresetuj mecze playoff.');
    }
    second.state = null;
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
    for (const { matchKey, teamA, teamB } of await loadVetoes(tx, stage.id)) {
      const match = matches.get(matchKey);
      if (match?.teamA !== String(teamA) || match.teamB !== String(teamB)) {
        await run(tx, 'DELETE FROM match_vetoes WHERE stage_id = ? AND match_key = ?', [stage.id, matchKey]);
      }
    }
    for (const report of await openReports(tx, stage.id)) {
      if (matches.get(report.matchKey)?.status !== 'live') {
        await run(tx, "UPDATE result_reports SET status = 'superseded' WHERE id = ?", [report.id]);
      }
    }
  }
  const finished = next.every((stage) => stage.state !== null && isFinished(stage.state));
  await run(tx, 'UPDATE tournaments SET status = ? WHERE id = ?', [finished ? 'finished' : 'running', tournamentId]);
}

export async function playView(db: Queryable, stages: Stage[], mapPool: string[] | null, viewer: {
  canManage: boolean;
  canJudge: (match: Match) => boolean;
  viewerId: number | null;
  /** Kapitan każdego zgłoszenia. */
  captains: Map<number, number | undefined>;
}): Promise<{ view: Pick<Tournament, 'play' | 'proposal' | 'playoffSeeds'>; withdrawn: Set<number> }> {
  const id = (team: string | null) => (team === null ? null : Number(team));
  const isMine = (team: string | null) =>
    team !== null && viewer.viewerId !== null && viewer.captains.get(Number(team)) === viewer.viewerId;
  const play: StageView[] = [];
  const withdrawn = new Set<number>();
  let proposal: Tournament['proposal'] = null;
  let playoffSeeds: Tournament['playoffSeeds'] = null;

  for (const { id: stageId, position, state } of stages) {
    if (!state) continue;
    // Późniejsza faza ma pierwszeństwo, bo tylko w niej można cofnąć wycofanie.
    for (const team of state.teams) {
      if (state.withdrawn.includes(team)) withdrawn.add(Number(team));
      else withdrawn.delete(Number(team));
    }
    const [schedule, reports, vetoes] = await Promise.all([
      rows<{ matchKey: string; scheduledAt: Date }>(db,
        'SELECT match_key AS matchKey, scheduled_at AS scheduledAt FROM match_schedule WHERE stage_id = ?', [stageId]),
      openReports(db, stageId),
      mapPool ? loadVetoes(db, stageId) : [],
    ]);
    const matches = matchesOf(state);
    play.push({
      position,
      format: state.format,
      standings: state.format !== 'swiss' ? [] : swissStandings(state).map(
        ({ team, wins, losses, buchholz, status }) => ({ team: Number(team), wins, losses, buchholz, status }),
      ),
      matches: matches.map((match) => {
        const mySide = isMine(match.teamA) ? 'A' : isMine(match.teamB) ? 'B' : null;
        const canJudge = viewer.canJudge(match);
        const report = canJudge || mySide
          ? reports.find((candidate) => candidate.matchKey === match.id) : undefined;
        const reportView: ReportView | null = report ? {
          id: report.id, side: report.side, result: report.result, disputed: report.status === 'disputed', note: report.note,
        } : null;
        return {
          key: match.id,
          round: match.round,
          position: match.position,
          bestOf: match.bestOf,
          teamA: id(match.teamA),
          teamB: id(match.teamB),
          status: match.status,
          result: match.result,
          winner: id(match.winner),
          automatic: match.automatic,
          scheduledAt: schedule.find((entry) => entry.matchKey === match.id)?.scheduledAt.toISOString() ?? null,
          mySide,
          canJudge,
          report: reportView,
          veto: vetoOf(state, match, mapPool, vetoes.find((entry) => entry.matchKey === match.id)?.moves),
        };
      }),
    });

    if (viewer.canManage && state.format === 'swiss') {
      if (!isSwissFinished(state)) {
        if (matches.every((match) => match.status === 'finished')) {
          const { pairs, rematches } = proposeSwissRound(state);
          const ids = ([a, b]: [string, string]): [number, number] => [Number(a), Number(b)];
          proposal = { round: state.rounds.length + 1, pairs: pairs.map(ids), rematches: rematches.map(ids) };
        }
      } else if (stages.some((stage) => stage.position > position && !stage.state)) {
        playoffSeeds = qualifiedTeams(state).map(Number);
      }
    }
  }
  return { view: { play, proposal, playoffSeeds }, withdrawn };
}
