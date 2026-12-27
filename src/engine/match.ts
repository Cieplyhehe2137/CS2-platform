/** Granice dla drabinek i dla całego turnieju; Swiss i grupy mają jeszcze własne. */
export const MIN_TEAMS = 4;
export const MAX_TEAMS = 64;

export type TeamId = string;
export type Side = 'A' | 'B';
export type BestOf = 1 | 3 | 5;

export interface MapScore {
  a: number;
  b: number;
  /** Etykieta dla ludzi; silnik jej nie używa. */
  map?: string;
}

export type MatchResult =
  | { kind: 'played'; maps: MapScore[] }
  | { kind: 'walkover'; winner: Side };

/** Fakt podany przez ludzi. `result: null` oznacza mecz w trakcie. */
export interface MatchRecord {
  teamA: TeamId;
  teamB: TeamId;
  result: MatchResult | null;
}

/** Wspólne dane etapu. Cała reszta (drabinka, tabela) jest z nich wyliczana. */
export interface StageFacts {
  records: Record<string, MatchRecord>;
  /** W kolejności wycofania: gdy wycofały się obie drużyny, przegrywa pierwsza. */
  withdrawn: TeamId[];
}

export type MatchStatus = 'waiting' | 'ready' | 'live' | 'finished' | 'bye';

export interface MatchSlot {
  id: string;
  round: number;
  position: number;
  bestOf: BestOf;
  teamA: TeamId | null;
  teamB: TeamId | null;
}

export interface Match extends MatchSlot {
  status: MatchStatus;
  result: MatchResult | null;
  winner: TeamId | null;
  loser: TeamId | null;
  /** Walkower wynikający z wycofania drużyny, a nie z decyzji organizatora. */
  automatic: boolean;
}

export type EngineErrorCode =
  | 'INVALID_CONFIG'
  | 'INVALID_RESULT'
  | 'INVALID_PAIRING'
  | 'INVALID_STATE'
  | 'NOT_FOUND'
  | 'DEPENDENT_STARTED';

export class EngineError extends Error {
  readonly code: EngineErrorCode;
  /** Mecze, które blokują operację. */
  readonly matchIds: string[];

  constructor(code: EngineErrorCode, message: string, matchIds: string[] = []) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.matchIds = matchIds;
  }
}

export function assertTeams(teams: readonly TeamId[]): void {
  if (teams.some((team) => team === '') || new Set(teams).size !== teams.length) {
    throw new EngineError('INVALID_CONFIG', 'Team ids must be non-empty and unique');
  }
}

/** Zwraca zwycięską stronę albo rzuca, gdy wynik nie rozstrzyga meczu. */
export function winningSide(result: MatchResult, bestOf: BestOf): Side {
  if (result.kind === 'walkover') return result.winner;

  const needed = (bestOf + 1) / 2;
  let a = 0;
  let b = 0;
  for (const map of result.maps) {
    if (a === needed || b === needed) {
      throw new EngineError('INVALID_RESULT', 'Map played after the match was decided');
    }
    const valid = [map.a, map.b].every((score) => Number.isInteger(score) && score >= 0);
    if (!valid || map.a === map.b) {
      throw new EngineError('INVALID_RESULT', 'Map score must be decisive, non-negative integers');
    }
    if (map.a > map.b) a++;
    else b++;
  }
  if (a !== needed && b !== needed) {
    throw new EngineError('INVALID_RESULT', `A BO${bestOf} needs ${needed} map win(s)`);
  }
  return a === needed ? 'A' : 'B';
}

export function resolveMatch(slot: MatchSlot, facts: StageFacts): Match {
  const { teamA, teamB } = slot;
  const open = { ...slot, result: null, winner: null, loser: null, automatic: false };
  if (teamA === null || teamB === null) return { ...open, status: 'waiting' };

  const finish = (result: MatchResult, automatic: boolean): Match => {
    const aWon = winningSide(result, slot.bestOf) === 'A';
    return {
      ...slot,
      status: 'finished',
      result,
      winner: aWon ? teamA : teamB,
      loser: aWon ? teamB : teamA,
      automatic,
    };
  };

  const record = facts.records[slot.id];
  if (record?.result) return finish(record.result, false);

  const firstOut = facts.withdrawn.find((team) => team === teamA || team === teamB);
  if (firstOut !== undefined) {
    return finish({ kind: 'walkover', winner: firstOut === teamA ? 'B' : 'A' }, true);
  }
  return { ...open, status: record ? 'live' : 'ready' };
}

export type MatchAction =
  | { type: 'start' }
  | { type: 'report'; result: MatchResult }
  | { type: 'correct'; result: MatchResult }
  | { type: 'reset' };

const ALLOWED: Record<MatchAction['type'], MatchStatus[]> = {
  start: ['ready'],
  report: ['ready', 'live'],
  correct: ['finished'],
  reset: ['live', 'finished'],
};

/** Nowe fakty po akcji na meczu. Wpływ na resztę etapu sprawdza dany format. */
export function applyAction(
  facts: StageFacts,
  matches: readonly Match[],
  matchId: string,
  action: MatchAction,
): StageFacts['records'] {
  const match = matches.find((candidate) => candidate.id === matchId);
  if (!match) throw new EngineError('NOT_FOUND', `Unknown match ${matchId}`);
  if (!ALLOWED[action.type].includes(match.status)) {
    throw new EngineError('INVALID_STATE', `Cannot ${action.type} a match that is ${match.status}`);
  }

  if (action.type === 'reset') {
    if (!facts.records[matchId]) {
      throw new EngineError('INVALID_STATE', 'An automatic walkover has nothing to reset');
    }
    const { [matchId]: _removed, ...rest } = facts.records;
    return rest;
  }

  const result = action.type === 'start' ? null : action.result;
  if (result) winningSide(result, match.bestOf);
  return {
    ...facts.records,
    [matchId]: { teamA: match.teamA!, teamB: match.teamB!, result },
  };
}

/** Rozpoczęty mecz musi zachować swoje drużyny; inaczej zmianę trzeba odrzucić. */
export function assertRecordedTeams({ records }: StageFacts, matches: readonly Match[]): void {
  const conflicts = matches.filter(({ id, teamA, teamB }) => {
    const record = records[id];
    return record && (record.teamA !== teamA || record.teamB !== teamB);
  });
  if (conflicts.length > 0) {
    throw new EngineError('DEPENDENT_STARTED', 'Reset the dependent matches first', conflicts.map((match) => match.id));
  }
}

export function changeWithdrawal(
  facts: StageFacts,
  teams: readonly TeamId[],
  team: TeamId,
  out: boolean,
): TeamId[] {
  if (!teams.includes(team)) throw new EngineError('NOT_FOUND', `Unknown team ${team}`);
  if (facts.withdrawn.includes(team) === out) {
    throw new EngineError('INVALID_STATE', out ? 'Team already withdrawn' : 'Team is not withdrawn');
  }
  return out ? [...facts.withdrawn, team] : facts.withdrawn.filter((other) => other !== team);
}
