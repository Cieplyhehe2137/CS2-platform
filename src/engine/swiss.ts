import {
  applyAction, assertTeams, changeWithdrawal, EngineError, resolveMatch,
} from './match.ts';
import type { BestOf, Match, MatchAction, StageFacts, TeamId } from './match.ts';

export type Pairing = [TeamId, TeamId];

export interface SwissState extends StageFacts {
  format: 'swiss';
  /** Kolejność to rozstawienie: pierwsza drużyna ma numer 1. */
  teams: TeamId[];
  /** Tyle wygranych daje awans i tyle porażek eliminuje. */
  target: number;
  bestOf: BestOf;
  /** Dla meczów o awans lub o odpadnięcie. */
  decidingBestOf: BestOf;
  /** Pary zatwierdzone przez organizatora. */
  rounds: Pairing[][];
}

export interface SwissOptions {
  teams: readonly TeamId[];
  bestOf?: BestOf;
  decidingBestOf?: BestOf;
}

/** Tylko te układy gwarantują parzystą liczbę drużyn w każdej grupie bilansu. */
const TARGET_BY_SIZE = new Map([[8, 2], [16, 3]]);

export function createSwiss(options: SwissOptions): SwissState {
  const { teams, bestOf = 1, decidingBestOf = bestOf } = options;
  assertTeams(teams);
  const target = TARGET_BY_SIZE.get(teams.length);
  if (target === undefined) throw new EngineError('INVALID_CONFIG', 'Swiss needs 8 or 16 teams');
  return {
    format: 'swiss',
    teams: [...teams],
    target,
    bestOf,
    decidingBestOf,
    rounds: [],
    records: {},
    withdrawn: [],
  };
}

export function swissMatches(state: SwissState): Match[] {
  const wins = new Map<TeamId, number>();
  const losses = new Map<TeamId, number>();
  const all: Match[] = [];
  state.rounds.forEach((pairs, index) => {
    const current = pairs.map(([teamA, teamB], position) => {
      const deciding = [wins.get(teamA) ?? 0, losses.get(teamA) ?? 0].includes(state.target - 1);
      return resolveMatch({
        id: `r${index + 1}m${position + 1}`,
        round: index + 1,
        position: position + 1,
        bestOf: deciding ? state.decidingBestOf : state.bestOf,
        teamA,
        teamB,
      }, state);
    });
    for (const { winner, loser } of current) {
      if (winner !== null) wins.set(winner, (wins.get(winner) ?? 0) + 1);
      if (loser !== null) losses.set(loser, (losses.get(loser) ?? 0) + 1);
    }
    all.push(...current);
  });
  return all;
}

export interface SwissStanding {
  team: TeamId;
  seed: number;
  wins: number;
  losses: number;
  /** Suma (wygrane - porażki) dotychczasowych rywali. */
  buchholz: number;
  status: 'active' | 'advanced' | 'eliminated';
}

export function swissStandings(state: SwissState): SwissStanding[] {
  const matches = swissMatches(state).filter((match) => match.status === 'finished');
  const count = (team: TeamId, key: 'winner' | 'loser') =>
    matches.filter((match) => match[key] === team).length;
  const rows = new Map(state.teams.map((team, index) => {
    const wins = count(team, 'winner');
    const losses = count(team, 'loser');
    const status: SwissStanding['status'] =
      wins === state.target ? 'advanced' : losses === state.target ? 'eliminated' : 'active';
    return [team, { team, seed: index + 1, wins, losses, buchholz: 0, status }];
  }));
  for (const { teamA, teamB } of matches) {
    const a = rows.get(teamA!)!;
    const b = rows.get(teamB!)!;
    a.buchholz += b.wins - b.losses;
    b.buchholz += a.wins - a.losses;
  }
  return [...rows.values()].sort((x, y) =>
    y.wins - x.wins || x.losses - y.losses || y.buchholz - x.buchholz || x.seed - y.seed);
}

export function isSwissFinished(state: SwissState): boolean {
  return swissStandings(state).every((row) => row.status !== 'active');
}

function assertReadyForNextRound(state: SwissState): void {
  const open = swissMatches(state).filter((match) => match.status !== 'finished');
  if (open.length > 0) {
    throw new EngineError('INVALID_STATE', 'Current round is not finished', open.map((m) => m.id));
  }
  if (isSwissFinished(state)) throw new EngineError('INVALID_STATE', 'Swiss stage is finished');
}

const pairKey = (a: TeamId, b: TeamId) => JSON.stringify(a < b ? [a, b] : [b, a]);

/** Najwyższy z najniższym, z najwyżej `rematches` powtórkami. Null, gdy się nie da. */
function pairPool(pool: TeamId[], played: Set<string>, rematches: number): Pairing[] | null {
  const [top, ...others] = pool;
  if (top === undefined) return [];
  for (let i = others.length - 1; i >= 0; i--) {
    const opponent = others[i]!;
    const left = rematches - (played.has(pairKey(top, opponent)) ? 1 : 0);
    if (left < 0) continue;
    const rest = pairPool(others.filter((_, index) => index !== i), played, left);
    if (rest) return [[top, opponent], ...rest];
  }
  return null;
}

export interface RoundProposal {
  pairs: Pairing[];
  /** Pary, które już ze sobą grały, bo inaczej nie dało się ułożyć rundy. */
  rematches: Pairing[];
}

export function proposeSwissRound(state: SwissState): RoundProposal {
  assertReadyForNextRound(state);
  if (state.rounds.length === 0) {
    const half = state.teams.length / 2;
    const pairs = state.teams
      .slice(0, half)
      .map((team, index): Pairing => [team, state.teams[index + half]!]);
    return { pairs, rematches: [] };
  }

  const played = new Set(state.rounds.flat().map(([a, b]) => pairKey(a, b)));
  // Tabela jest już posortowana, więc grupy bilansu zachowują kolejność.
  const active = swissStandings(state).filter((row) => row.status === 'active');
  const pools = Map.groupBy(active, (row) => row.wins);
  const pairs = [...pools.values()].flatMap((rows) => {
    const pool = rows.map((row) => row.team);
    for (let allowed = 0; ; allowed++) {
      const found = pairPool(pool, played, allowed);
      if (found) return found;
    }
  });
  return { pairs, rematches: pairs.filter(([a, b]) => played.has(pairKey(a, b))) };
}

/** Organizator może zmienić propozycję, ale tylko w obrębie tego samego bilansu. */
export function publishSwissRound(state: SwissState, pairs: readonly Pairing[]): SwissState {
  assertReadyForNextRound(state);
  const active = new Map(
    swissStandings(state).filter((row) => row.status === 'active').map((row) => [row.team, row]),
  );
  const used = pairs.flat();
  if (used.length !== active.size || new Set(used).size !== used.length
    || used.some((team) => !active.has(team))) {
    throw new EngineError('INVALID_PAIRING', 'Every active team must be paired exactly once');
  }
  if (pairs.some(([a, b]) => active.get(a)!.wins !== active.get(b)!.wins)) {
    throw new EngineError('INVALID_PAIRING', 'Paired teams must have the same record');
  }
  return { ...state, rounds: [...state.rounds, pairs.map(([a, b]): Pairing => [a, b])] };
}

/**
 * Zmiana zwycięzcy unieważnia pary późniejszych rund. Nierozpoczęte rundy znikają
 * i trzeba je ułożyć od nowa; rozpoczęte blokują zmianę.
 */
function settled(previous: SwissState, next: SwissState): SwissState {
  const before = swissMatches(previous);
  const after = swissMatches(next);
  const changed = after.find((match, index) => match.winner !== before[index]!.winner);
  if (!changed) return next;

  const started = after.filter((m) => m.round > changed.round && next.records[m.id]);
  if (started.length > 0) {
    throw new EngineError(
      'DEPENDENT_STARTED', 'Reset the later rounds first', started.map((m) => m.id),
    );
  }
  return { ...next, rounds: next.rounds.slice(0, changed.round) };
}

export function updateSwiss(state: SwissState, matchId: string, action: MatchAction): SwissState {
  const records = applyAction(state, swissMatches(state), matchId, action);
  return settled(state, { ...state, records });
}

export function setSwissWithdrawal(state: SwissState, team: TeamId, out: boolean): SwissState {
  return settled(state, { ...state, withdrawn: changeWithdrawal(state, state.teams, team, out) });
}
