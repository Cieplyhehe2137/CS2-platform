import { EngineError } from './match.ts';
import type { TeamId } from './match.ts';
import { createSingleElimination } from './single-elimination.ts';
import type { SingleEliminationOptions, SingleEliminationState } from './single-elimination.ts';
import { isSwissFinished, swissStandings } from './swiss.ts';
import type { SwissState } from './swiss.ts';

export function qualifiedTeams(swiss: SwissState): TeamId[] {
  return swissStandings(swiss).filter((row) => row.status === 'advanced').map((row) => row.team);
}

/** Bez `teams` rozstawienie wynika z tabeli Swiss; organizator może podać własne. */
export function createPlayoffs(
  swiss: SwissState,
  options: Partial<SingleEliminationOptions> = {},
): SingleEliminationState {
  if (!isSwissFinished(swiss)) throw new EngineError('INVALID_STATE', 'Swiss stage is not finished');
  const qualified = qualifiedTeams(swiss);
  const playoffs = createSingleElimination({ ...options, teams: options.teams ?? qualified });
  if (!hasSameTeams(playoffs.teams, qualified)) {
    throw new EngineError('INVALID_CONFIG', 'Playoffs must contain exactly the qualified teams');
  }
  return { ...playoffs, withdrawn: swiss.withdrawn.filter((team) => qualified.includes(team)) };
}

/** Do sprawdzenia przed zapisaniem korekty w Swiss, gdy playoffy już istnieją. */
export function playoffsMatchSwiss(swiss: SwissState, playoffs: SingleEliminationState): boolean {
  return isSwissFinished(swiss) && hasSameTeams(playoffs.teams, qualifiedTeams(swiss));
}

function hasSameTeams(a: readonly TeamId[], b: readonly TeamId[]): boolean {
  return a.length === b.length && a.every((team) => b.includes(team));
}
