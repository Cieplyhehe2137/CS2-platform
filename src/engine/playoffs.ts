import { createDoubleElimination, doubleEliminationPodium } from './double-elimination.ts';
import type { DoubleEliminationState } from './double-elimination.ts';
import { groupQualifiers, isGroupsFinished } from './groups.ts';
import type { GroupsState } from './groups.ts';
import { EngineError } from './match.ts';
import type { TeamId } from './match.ts';
import { createSingleElimination, singleEliminationPodium } from './single-elimination.ts';
import type { Podium, SingleEliminationOptions, SingleEliminationState } from './single-elimination.ts';
import { isSwissFinished, swissStandings } from './swiss.ts';
import type { SwissState } from './swiss.ts';

/** Faza, z której wychodzi się do playoffów. */
export type QualifierState = SwissState | GroupsState;
/** Drabinka, która kończy turniej. */
export type BracketState = SingleEliminationState | DoubleEliminationState;

export const isBracket = (state: QualifierState | BracketState): state is BracketState =>
  state.format === 'single_elimination' || state.format === 'double_elimination';

export const bracketPodium = (state: BracketState): Podium =>
  state.format === 'single_elimination' ? singleEliminationPodium(state) : doubleEliminationPodium(state);

export const isQualifierFinished = (state: QualifierState): boolean =>
  state.format === 'swiss' ? isSwissFinished(state) : isGroupsFinished(state);

/** Awansujący w kolejności rozstawienia playoffów. */
export function qualifiedTeams(state: QualifierState): TeamId[] {
  if (state.format === 'groups') return groupQualifiers(state);
  return swissStandings(state).filter((row) => row.status === 'advanced').map((row) => row.team);
}

type PlayoffOptions<Format> = Partial<SingleEliminationOptions> & { format?: Format };

/** Bez `teams` rozstawienie wynika z tabeli; organizator może podać własne. */
export function createPlayoffs(qualifier: QualifierState, options?: PlayoffOptions<'single_elimination'>): SingleEliminationState;
export function createPlayoffs(qualifier: QualifierState, options: PlayoffOptions<BracketState['format']>): BracketState;
export function createPlayoffs(
  qualifier: QualifierState,
  options: PlayoffOptions<BracketState['format']> = {},
): BracketState {
  if (!isQualifierFinished(qualifier)) throw new EngineError('INVALID_STATE', 'Previous stage is not finished');
  const qualified = qualifiedTeams(qualifier);
  const create = options.format === 'double_elimination' ? createDoubleElimination : createSingleElimination;
  const playoffs = create({ ...options, teams: options.teams ?? qualified });
  if (!hasSameTeams(playoffs.teams, qualified)) {
    throw new EngineError('INVALID_CONFIG', 'Playoffs must contain exactly the qualified teams');
  }
  return { ...playoffs, withdrawn: qualifier.withdrawn.filter((team) => qualified.includes(team)) };
}

/** Do sprawdzenia przed zapisaniem korekty w poprzedniej fazie, gdy playoffy już istnieją. */
export function playoffsMatchQualifier(qualifier: QualifierState, playoffs: BracketState): boolean {
  return isQualifierFinished(qualifier) && hasSameTeams(playoffs.teams, qualifiedTeams(qualifier));
}

function hasSameTeams(a: readonly TeamId[], b: readonly TeamId[]): boolean {
  return a.length === b.length && a.every((team) => b.includes(team));
}
