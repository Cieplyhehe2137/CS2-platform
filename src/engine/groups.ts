import { applyAction, assertTeams, changeWithdrawal, EngineError, resolveMatch } from './match.ts';
import type { BestOf, Match, MatchAction, StageFacts, TeamId } from './match.ts';
import { bracketOrder } from './single-elimination.ts';

export const MIN_GROUP_SIZE = 3;
/** Przy 16 drużynach grupa to już 15 kolejek i 120 meczów. */
export const MAX_GROUP_SIZE = 16;

export interface GroupsState extends StageFacts {
  format: 'groups';
  /** Kolejność to rozstawienie: pierwsza drużyna ma numer 1. Wynika z niej podział na grupy. */
  teams: TeamId[];
  groups: number;
  /** Tyle najlepszych drużyn wychodzi z każdej grupy. */
  advance: number;
  bestOf: BestOf;
}

export interface GroupsOptions {
  teams: readonly TeamId[];
  groups: number;
  advance: number;
  bestOf?: BestOf;
}

export interface GroupMatch extends Match {
  /** Numer grupy od 1. */
  group: number;
}

/** Podział wężykiem: 1, 2, 3, 4, a potem 5 do grupy z 4, 6 do grupy z 3 i tak dalej. */
export function splitIntoGroups<T>(teams: readonly T[], groups: number): T[][] {
  const split = Array.from({ length: groups }, (): T[] => []);
  teams.forEach((team, index) => {
    const offset = index % groups;
    const isWayBack = Math.floor(index / groups) % 2 === 1;
    split[isWayBack ? groups - 1 - offset : offset]!.push(team);
  });
  return split;
}

export function createGroups(options: GroupsOptions): GroupsState {
  const { teams, groups, advance, bestOf = 1 } = options;
  assertTeams(teams);
  const isCount = (value: number) => Number.isInteger(value) && value >= 1;
  if (!isCount(groups) || !isCount(advance)) {
    throw new EngineError('INVALID_CONFIG', 'Groups and advancing teams must be positive integers');
  }
  const smallest = Math.floor(teams.length / groups);
  if (smallest < MIN_GROUP_SIZE || smallest <= advance) {
    throw new EngineError('INVALID_CONFIG', 'Groups are too small');
  }
  if (Math.ceil(teams.length / groups) > MAX_GROUP_SIZE) throw new EngineError('INVALID_CONFIG', 'Groups are too big');
  return { format: 'groups', teams: [...teams], groups, advance, bestOf, records: {}, withdrawn: [] };
}

/** Metoda karuzeli: każdy z każdym, a najwyżej rozstawieni grają ze sobą na końcu. */
function roundRobin(teams: readonly TeamId[]): [TeamId, TeamId][][] {
  let circle: (TeamId | null)[] = teams.length % 2 === 0 ? [...teams] : [...teams, null];
  const rounds: [TeamId, TeamId][][] = [];
  for (let round = 1; round < circle.length; round++) {
    const pairs: [TeamId, TeamId][] = [];
    for (let i = 0; i < circle.length / 2; i++) {
      const a = circle[i] ?? null;
      const b = circle[circle.length - 1 - i] ?? null;
      // Przy nieparzystej liczbie drużyn jedna pauzuje.
      if (a !== null && b !== null) pairs.push([a, b]);
    }
    rounds.push(pairs);
    circle = [circle[0]!, circle.at(-1)!, ...circle.slice(1, -1)];
  }
  return rounds;
}

export function groupMatches(state: GroupsState): GroupMatch[] {
  return splitIntoGroups(state.teams, state.groups).flatMap((teams, index) =>
    roundRobin(teams).flatMap((pairs, round) => pairs.map(([teamA, teamB], position) => ({
      ...resolveMatch({
        id: `g${index + 1}r${round + 1}m${position + 1}`,
        round: round + 1,
        position: position + 1,
        bestOf: state.bestOf,
        teamA,
        teamB,
      }, state),
      group: index + 1,
    }))));
}

export interface GroupStanding {
  team: TeamId;
  group: number;
  seed: number;
  wins: number;
  losses: number;
  /** Różnica map; walkower liczy się jak wygrana bez straty mapy. */
  mapDiff: number;
  /** Różnica rund; walkower jej nie zmienia. */
  roundDiff: number;
  status: 'active' | 'advanced' | 'eliminated';
}

/** Remis rozstrzygają mecze między remisującymi, potem różnica map, różnica rund i rozstawienie. */
function ranked(tied: GroupStanding[], matches: readonly Match[]): GroupStanding[] {
  if (tied.length < 2) return tied;
  const teams = new Set(tied.map((row) => row.team));
  const mutual = matches.filter((match) => teams.has(match.teamA!) && teams.has(match.teamB!));
  const byWins = Map.groupBy(tied, (row) => mutual.filter((match) => match.winner === row.team).length);
  if (byWins.size === 1) {
    return tied.toSorted((x, y) => y.mapDiff - x.mapDiff || y.roundDiff - x.roundDiff || x.seed - y.seed);
  }
  // Kto po tym nadal remisuje, jest porównywany od nowa, już we własnym gronie.
  return [...byWins].toSorted(([x], [y]) => y - x).flatMap(([, rows]) => ranked(rows, matches));
}

/** Grupa po grupie, w każdej od pierwszego miejsca. */
export function groupStandings(state: GroupsState): GroupStanding[] {
  const all = groupMatches(state);
  const needed = (state.bestOf + 1) / 2;
  return splitIntoGroups(state.teams, state.groups).flatMap((teams, index) => {
    const matches = all.filter((match) => match.group === index + 1);
    const finished = matches.filter((match) => match.status === 'finished');
    const rows = teams.map((team): GroupStanding => {
      const row: GroupStanding = {
        team, group: index + 1, seed: state.teams.indexOf(team) + 1,
        wins: 0, losses: 0, mapDiff: 0, roundDiff: 0, status: 'active',
      };
      for (const { teamA, teamB, winner, result } of finished) {
        if (team !== teamA && team !== teamB) continue;
        if (winner === team) row.wins++;
        else row.losses++;
        if (result!.kind === 'walkover') {
          row.mapDiff += winner === team ? needed : -needed;
          continue;
        }
        for (const { a, b } of result!.maps) {
          const diff = team === teamA ? a - b : b - a;
          row.mapDiff += Math.sign(diff);
          row.roundDiff += diff;
        }
      }
      return row;
    });
    const order = [...Map.groupBy(rows, (row) => row.wins)]
      .toSorted(([x], [y]) => y - x)
      .flatMap(([, tied]) => ranked(tied, finished));
    if (finished.length < matches.length) return order;
    return order.map((row, place) => ({ ...row, status: place < state.advance ? 'advanced' : 'eliminated' }));
  });
}

export function isGroupsFinished(state: GroupsState): boolean {
  return groupMatches(state).every((match) => match.status === 'finished');
}

/**
 * Najtańsze przypisanie wierszy do kolumn, metodą węgierską. Zwraca kolumnę dla każdego wiersza.
 * Sprawdzanie wszystkich kolejności byłoby przy 16 grupach niewykonalne.
 */
export function cheapestAssignment(costs: readonly (readonly number[])[]): number[] {
  const size = costs.length;
  const rowPrice = Array<number>(size + 1).fill(0);
  const columnPrice = Array<number>(size + 1).fill(0);
  /** Wiersz przypisany do kolumny; indeksy od 1, a 0 oznacza brak. */
  const rowOf = Array<number>(size + 1).fill(0);
  for (let row = 1; row <= size; row++) {
    const slack = Array<number>(size + 1).fill(Infinity);
    const previous = Array<number>(size + 1).fill(0);
    const visited = Array<boolean>(size + 1).fill(false);
    let column = 0;
    rowOf[0] = row;
    do {
      visited[column] = true;
      const current = rowOf[column]!;
      let step = Infinity;
      let next = 0;
      for (let other = 1; other <= size; other++) {
        if (visited[other]) continue;
        const cost = costs[current - 1]![other - 1]! - rowPrice[current]! - columnPrice[other]!;
        if (cost < slack[other]!) [slack[other], previous[other]] = [cost, column];
        if (slack[other]! < step) [step, next] = [slack[other]!, other];
      }
      for (let other = 0; other <= size; other++) {
        if (visited[other]) {
          rowPrice[rowOf[other]!]! += step;
          columnPrice[other]! -= step;
        } else {
          slack[other]! -= step;
        }
      }
      column = next;
    } while (rowOf[column] !== 0);
    // Przesuwa przypisania wzdłuż znalezionej ścieżki.
    while (column !== 0) {
      rowOf[column] = rowOf[previous[column]!]!;
      column = previous[column]!;
    }
  }
  const columns = Array<number>(size);
  for (let column = 1; column <= size; column++) columns[rowOf[column]! - 1] = column - 1;
  return columns;
}

/** Tyle o następnej fazie wystarcza, żeby rozdzielić drużyny z jednej grupy. */
export interface NextStage {
  format: string;
  groups?: number;
  /** Tyle najwyżej rozstawionych drużyn zaczyna dopiero od niej. */
  joining?: number;
}

/** Koszt spotkania drużyn o podanych miejscach w rozstawieniu: im wcześniej na siebie trafią, tym drożej. */
function meetingCost(count: number, next?: NextStage): (a: number, b: number) => number {
  // Swiss zaczyna się od meczów górnej połowy z dolną, dalsze pary zależą już od wyników.
  if (next?.format === 'swiss') return (a, b) => (Math.abs(a - b) === count / 2 ? 1 : 0);
  if (next?.format === 'groups' || next?.format === 'group_brackets') {
    const split = splitIntoGroups(Array.from({ length: count }, (_, index) => index), next.groups!);
    const groupOf = (index: number) => split.findIndex((group) => group.includes(index));
    return (a, b) => (groupOf(a) === groupOf(b) ? 1 : 0);
  }
  const slots = bracketOrder(2 ** Math.ceil(Math.log2(count)));
  const slotOf = (index: number) => slots.indexOf(index + 1);
  return (a, b) => {
    let round = 1;
    while (Math.floor(slotOf(a) / 2 ** round) !== Math.floor(slotOf(b) / 2 ** round)) round++;
    return 100 ** (Math.log2(slots.length) - round);
  };
}

/**
 * `rows` to awansujący, grupa po grupie. Zwraca ich w kolejności rozstawienia następnej fazy: najpierw zwycięzcy grup, potem drugie miejsca i tak dalej.
 * W obrębie miejsca kolejność jest taka, żeby drużyny z jednej grupy spotkały się jak najpóźniej.
 */
export function groupQualifiers(
  rows: readonly { team: TeamId; group: number }[], { groups, advance }: { groups: number; advance: number }, next?: NextStage,
): TeamId[] {
  const first = next?.joining ?? 0;
  const byPlace = Array.from({ length: advance }, (_, place) =>
    rows.filter((_row, index) => index % advance === place));
  const cost = meetingCost(first + groups * advance, next);
  return byPlace.reduce((placed: (typeof rows)[number][], tier) => {
    const seats = cheapestAssignment(tier.map((row) => tier.map((_, seat) => placed.reduce(
      (total, other, index) => (other.group === row.group ? total + cost(first + index, first + placed.length + seat) : total), 0))));
    return [...placed, ...tier.map((_, seat) => tier[seats.indexOf(seat)]!)];
  }, []).map((row) => row.team);
}

export function updateGroups(state: GroupsState, matchId: string, action: MatchAction): GroupsState {
  return { ...state, records: applyAction(state, groupMatches(state), matchId, action) };
}

export function setGroupsWithdrawal(state: GroupsState, team: TeamId, out: boolean): GroupsState {
  return { ...state, withdrawn: changeWithdrawal(state, state.teams, team, out) };
}
