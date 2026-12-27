import {
  applyAction, assertRecordedTeams, assertTeams, changeWithdrawal, EngineError, MAX_TEAMS, MIN_TEAMS, resolveMatch,
} from './match.ts';
import type { BestOf, Match, MatchAction, StageFacts, TeamId } from './match.ts';
import { bracketOrder } from './single-elimination.ts';
import type { Podium } from './single-elimination.ts';

export const GRAND_FINAL_ID = 'final';

export interface DoubleEliminationState extends StageFacts {
  format: 'double_elimination';
  /** Kolejność to rozstawienie: pierwsza drużyna ma numer 1. */
  teams: TeamId[];
  bestOf: BestOf;
  /** Tylko dla wielkiego finału. */
  finalBestOf: BestOf;
}

export interface DoubleEliminationOptions {
  teams: readonly TeamId[];
  bestOf?: BestOf;
  finalBestOf?: BestOf;
}

export interface BracketMatch extends Match {
  /** Drabinka wygranych, przegranych albo wielki finał. `round` liczy się osobno w każdej z nich. */
  bracket: 'upper' | 'lower' | 'final';
}

export function createDoubleElimination(options: DoubleEliminationOptions): DoubleEliminationState {
  const { teams, bestOf = 1, finalBestOf = bestOf } = options;
  assertTeams(teams);
  if (teams.length < MIN_TEAMS || teams.length > MAX_TEAMS) {
    throw new EngineError('INVALID_CONFIG', `Double elimination needs ${MIN_TEAMS} to ${MAX_TEAMS} teams`);
  }
  return { format: 'double_elimination', teams: [...teams], bestOf, finalBestOf, records: {}, withdrawn: [] };
}

/** `null` to drużyna jeszcze nieznana, a `undefined` to miejsce, na które nikt nigdy nie trafi. */
type Entrant = TeamId | null | undefined;

const winnerOf = (match: BracketMatch | undefined): Entrant => match?.winner;
/** Po wolnym losie nikt nie spada do drabinki przegranych. */
const loserOf = (match: BracketMatch | undefined): Entrant => (match?.status === 'bye' ? undefined : match?.loser);

/**
 * Miejsca w drabince przegranych dla przegranych kolejnych rund wygranych. Każda runda trafia do innej
 * części, żeby jak najdłużej nikt nie wpadł na rywala, z którym już grał.
 */
function dropOrder<T>(losers: T[], round: number): T[] {
  if (round === 2) return losers.toReversed();
  if (losers.length < 4) return losers;
  if (round === 3) return [...losers.slice(losers.length / 2), ...losers.slice(0, losers.length / 2)];
  return losers.map((_, index) => losers[index ^ 1]!);
}

export function doubleEliminationMatches(state: DoubleEliminationState): BracketMatch[] {
  /** Bez obu drużyn meczu nie ma wcale, a bez jednej druga ma wolny los. */
  const play = (bracket: 'upper' | 'lower', round: number, pairs: [Entrant, Entrant][]) =>
    pairs.map(([a, b], index): BracketMatch | undefined => {
      if (a === undefined && b === undefined) return undefined;
      const slot = {
        id: `${bracket === 'upper' ? 'r' : 'l'}${round}m${index + 1}`, round, position: index + 1, bestOf: state.bestOf,
      };
      if (a !== undefined && b !== undefined) return { ...resolveMatch({ ...slot, teamA: a, teamB: b }, state), bracket };
      const alone = a ?? b ?? null;
      return {
        ...slot, bracket, teamA: alone, teamB: null, status: 'bye', result: null, winner: alone, loser: null, automatic: false,
      };
    });
  const neighbours = (entrants: Entrant[]) =>
    Array.from({ length: entrants.length / 2 }, (_, index): [Entrant, Entrant] => [entrants[index * 2], entrants[index * 2 + 1]]);

  const size = 2 ** Math.ceil(Math.log2(state.teams.length));
  const rounds = Math.log2(size);
  const upper: (BracketMatch | undefined)[][] = [];
  let entrants: Entrant[] = bracketOrder(size).map((seed) => state.teams[seed - 1]);
  for (let round = 1; round <= rounds; round++) {
    const current = play('upper', round, neighbours(entrants));
    upper.push(current);
    entrants = current.map(winnerOf);
  }

  const lower = [play('lower', 1, neighbours(upper[0]!.map(loserOf)))];
  for (let round = 2; round <= rounds; round++) {
    const dropped = dropOrder(upper[round - 1]!.map(loserOf), round);
    const waiting = lower.at(-1)!.map(winnerOf);
    const current = play('lower', lower.length + 1, dropped.map((team, index) => [team, waiting[index]]));
    lower.push(current);
    if (round < rounds) lower.push(play('lower', lower.length + 1, neighbours(current.map(winnerOf))));
  }

  const final: BracketMatch = {
    ...resolveMatch({
      id: GRAND_FINAL_ID,
      round: 1,
      position: 1,
      bestOf: state.finalBestOf,
      teamA: upper.at(-1)![0]!.winner,
      teamB: lower.at(-1)![0]!.winner,
    }, state),
    bracket: 'final',
  };
  return [...upper.flat(), ...lower.flat(), final].filter((match) => match !== undefined);
}

function checked(next: DoubleEliminationState): DoubleEliminationState {
  assertRecordedTeams(next, doubleEliminationMatches(next));
  return next;
}

export function updateDoubleElimination(
  state: DoubleEliminationState, matchId: string, action: MatchAction,
): DoubleEliminationState {
  return checked({ ...state, records: applyAction(state, doubleEliminationMatches(state), matchId, action) });
}

export function setDoubleEliminationWithdrawal(
  state: DoubleEliminationState, team: TeamId, out: boolean,
): DoubleEliminationState {
  return checked({ ...state, withdrawn: changeWithdrawal(state, state.teams, team, out) });
}

/** Trzeci jest przegrany z finału drabinki przegranych. */
export function doubleEliminationPodium(state: DoubleEliminationState): Podium {
  const matches = doubleEliminationMatches(state);
  const final = matches.at(-1)!;
  return {
    finished: final.status === 'finished',
    first: final.winner,
    second: final.loser,
    third: matches.at(-2)!.loser,
  };
}
