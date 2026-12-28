import { doubleEliminationMatches } from './double-elimination.ts';
import { groupBracketMatches } from './group-brackets.ts';
import type { GroupBracketsState } from './group-brackets.ts';
import { groupMatches } from './groups.ts';
import type { GroupsState } from './groups.ts';
import { assertRecordedTeams, EngineError } from './match.ts';
import type { TeamId } from './match.ts';
import { hasSameTeams } from './playoffs.ts';
import type { BracketState } from './playoffs.ts';
import { singleEliminationMatches } from './single-elimination.ts';

/**
 * Nowe miejsca drużyn w trwającej fazie. Dalsze rundy drabinki wynikają z wyników, więc przestawić da się
 * tylko miejsca startowe. Mecz, który już ruszył, musi zachować swoje drużyny.
 */
export function arrangeTeams<State extends GroupsState | GroupBracketsState | BracketState>(state: State, teams: readonly TeamId[]): State {
  if (!hasSameTeams(teams, state.teams)) throw new EngineError('INVALID_CONFIG', 'Arrangement must keep the same teams');
  const next = { ...state, teams: [...teams] };
  assertRecordedTeams(next, next.format === 'groups' ? groupMatches(next)
    : next.format === 'group_brackets' ? groupBracketMatches(next)
    : next.format === 'single_elimination' ? singleEliminationMatches(next) : doubleEliminationMatches(next));
  return next;
}
