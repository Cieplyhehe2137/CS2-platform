import {
  applyAction, assertRecordedTeams, assertTeams, changeWithdrawal, EngineError, MAX_TEAMS, MIN_TEAMS, resolveMatch,
} from './match.ts';
import type { BestOf, Match, MatchAction, StageFacts, TeamId } from './match.ts';

export const THIRD_PLACE_ID = 'third';

export interface SingleEliminationState extends StageFacts {
  format: 'single_elimination';
  /** Kolejność to rozstawienie: pierwsza drużyna ma numer 1. */
  teams: TeamId[];
  bestOf: BestOf;
  finalBestOf: BestOf;
  thirdPlace: boolean;
}

export interface SingleEliminationOptions {
  teams: readonly TeamId[];
  bestOf?: BestOf;
  finalBestOf?: BestOf;
  thirdPlace?: boolean;
}

export function createSingleElimination(options: SingleEliminationOptions): SingleEliminationState {
  const { teams, bestOf = 1, finalBestOf = bestOf, thirdPlace = false } = options;
  assertTeams(teams);
  if (teams.length < MIN_TEAMS || teams.length > MAX_TEAMS) {
    throw new EngineError('INVALID_CONFIG', `Single elimination needs ${MIN_TEAMS} to ${MAX_TEAMS} teams`);
  }
  return {
    format: 'single_elimination',
    teams: [...teams],
    bestOf,
    finalBestOf,
    thirdPlace,
    records: {},
    withdrawn: [],
  };
}

/** Układ, w którym numery 1 i 2 mogą trafić na siebie dopiero w finale. */
export function bracketOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const sum = order.length * 2 + 1;
    order = order.flatMap((seed) => [seed, sum - seed]);
  }
  return order;
}

export function singleEliminationMatches(state: SingleEliminationState): Match[] {
  const size = 2 ** Math.ceil(Math.log2(state.teams.length));
  const rounds = Math.log2(size);
  const all: Match[] = [];
  let semifinals: Match[] = [];
  let entrants = bracketOrder(size).map((seed) => state.teams[seed - 1] ?? null);

  for (let round = 1; round <= rounds; round++) {
    const current: Match[] = [];
    for (let i = 0; i < entrants.length; i += 2) {
      const slot = {
        id: `r${round}m${i / 2 + 1}`,
        round,
        position: i / 2 + 1,
        bestOf: round === rounds ? state.finalBestOf : state.bestOf,
        teamA: entrants[i] ?? null,
        teamB: entrants[i + 1] ?? null,
      };
      const match = resolveMatch(slot, state);
      // Puste miejsce w pierwszej rundzie to wolny los; dalej oznacza czekanie.
      current.push(
        round === 1 && slot.teamB === null
          ? { ...match, status: 'bye', winner: slot.teamA }
          : match,
      );
    }
    if (round === rounds - 1) semifinals = current;
    all.push(...current);
    entrants = current.map((match) => match.winner);
  }

  if (state.thirdPlace) {
    all.push(resolveMatch({
      id: THIRD_PLACE_ID,
      round: rounds,
      position: 2,
      bestOf: state.bestOf,
      teamA: semifinals[0]!.loser,
      teamB: semifinals[1]!.loser,
    }, state));
  }
  return all;
}

function checked(next: SingleEliminationState): SingleEliminationState {
  assertRecordedTeams(next, singleEliminationMatches(next));
  return next;
}

export function updateSingleElimination(
  state: SingleEliminationState,
  matchId: string,
  action: MatchAction,
): SingleEliminationState {
  const records = applyAction(state, singleEliminationMatches(state), matchId, action);
  return checked({ ...state, records });
}

export function setSingleEliminationWithdrawal(
  state: SingleEliminationState,
  team: TeamId,
  out: boolean,
): SingleEliminationState {
  return checked({ ...state, withdrawn: changeWithdrawal(state, state.teams, team, out) });
}

export interface Podium {
  finished: boolean;
  first: TeamId | null;
  second: TeamId | null;
  third: TeamId | null;
}

export function singleEliminationPodium(state: SingleEliminationState): Podium {
  const matches = singleEliminationMatches(state);
  const third = matches.find((match) => match.id === THIRD_PLACE_ID);
  const final = matches.filter((match) => match.id !== THIRD_PLACE_ID).at(-1)!;
  return {
    finished: matches.every((match) => match.status === 'finished' || match.status === 'bye'),
    first: final.winner,
    second: final.loser,
    third: third?.winner ?? null,
  };
}
