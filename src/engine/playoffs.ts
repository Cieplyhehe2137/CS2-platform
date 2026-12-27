import { doubleEliminationPodium } from './double-elimination.ts';
import type { DoubleEliminationState } from './double-elimination.ts';
import { groupQualifiers, isGroupsFinished } from './groups.ts';
import type { GroupsState, NextStage } from './groups.ts';
import { EngineError } from './match.ts';
import type { TeamId } from './match.ts';
import { singleEliminationPodium } from './single-elimination.ts';
import type { Podium, SingleEliminationState } from './single-elimination.ts';
import { isSwissFinished, swissStandings } from './swiss.ts';
import type { SwissState } from './swiss.ts';

/** Faza, z której awansuje się do następnej. */
export type QualifierState = SwissState | GroupsState;
/** Drabinka, która kończy turniej. */
export type BracketState = SingleEliminationState | DoubleEliminationState;

export const isBracket = (state: QualifierState | BracketState): state is BracketState =>
  state.format === 'single_elimination' || state.format === 'double_elimination';

export const bracketPodium = (state: BracketState): Podium =>
  state.format === 'single_elimination' ? singleEliminationPodium(state) : doubleEliminationPodium(state);

export const isQualifierFinished = (state: QualifierState): boolean =>
  state.format === 'swiss' ? isSwissFinished(state) : isGroupsFinished(state);

/** Awansujący w kolejności rozstawienia następnej fazy; bez `next` w kolejności dla drabinki. */
export function qualifiedTeams(state: QualifierState, next?: NextStage): TeamId[] {
  if (state.format === 'groups') return groupQualifiers(state, next);
  return swissStandings(state).filter((row) => row.status === 'advanced').map((row) => row.team);
}

/** `create` buduje fazę z podanych drużyn. Bez `order` rozstawienie wynika z tabeli; organizator może podać własne. */
export function createNextStage<State extends QualifierState | BracketState>(
  qualifier: QualifierState, next: NextStage, create: (teams: TeamId[]) => State, order?: TeamId[],
): State {
  if (!isQualifierFinished(qualifier)) throw new EngineError('INVALID_STATE', 'Previous stage is not finished');
  const qualified = qualifiedTeams(qualifier, next);
  const state = create(order ?? qualified);
  if (!hasSameTeams(state.teams, qualified)) {
    throw new EngineError('INVALID_CONFIG', 'Next stage must contain exactly the qualified teams');
  }
  return { ...state, withdrawn: qualifier.withdrawn.filter((team) => qualified.includes(team)) };
}

/** Do sprawdzenia przed zapisaniem korekty, gdy następna faza już istnieje. */
export function matchesQualifier(qualifier: QualifierState, next: QualifierState | BracketState): boolean {
  return isQualifierFinished(qualifier) && hasSameTeams(next.teams, qualifiedTeams(qualifier));
}

export function hasSameTeams(a: readonly TeamId[], b: readonly TeamId[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every((team) => b.includes(team));
}
