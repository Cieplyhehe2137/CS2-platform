import { playBrackets } from './double-elimination.ts';
import type { BracketMatch } from './double-elimination.ts';
import { groupQualifiers, splitIntoGroups } from './groups.ts';
import type { NextStage } from './groups.ts';
import { applyAction, assertRecordedTeams, assertTeams, changeWithdrawal, EngineError, MAX_TEAMS, MIN_TEAMS } from './match.ts';
import type { BestOf, MatchAction, StageFacts, TeamId } from './match.ts';

export type Elimination = 'single' | 'double';

/**
 * Osobna drabinka w każdej grupie, grana tylko do chwili, gdy zostanie tylu, ilu awansuje.
 * Cztery drużyny i dwa awanse to układ GSL, a jedna duża grupa to kwalifikacje.
 */
export interface GroupBracketsState extends StageFacts {
  format: 'group_brackets';
  /** Kolejność to rozstawienie: pierwsza drużyna ma numer 1. Wynika z niej podział na grupy. */
  teams: TeamId[];
  elimination: Elimination;
  groups: number;
  advance: number;
  /** Dla pierwszej rundy każdej grupy. */
  openingBestOf: BestOf;
  bestOf: BestOf;
}

export interface GroupBracketsOptions {
  teams: readonly TeamId[];
  elimination?: Elimination;
  groups: number;
  advance: number;
  openingBestOf?: BestOf;
  bestOf?: BestOf;
}

export interface GroupBracketMatch extends BracketMatch {
  /** Numer grupy od 1. */
  group: number;
}

interface Plan {
  upper: number;
  lower: number;
  final: boolean;
  /** Przegrani ostatniej rundy wygranych też awansują, jak drugie miejsce w grupach IEM. */
  losersAdvance: boolean;
}

/** Ile rund trzeba zagrać, żeby zostało dokładnie `advance` drużyn; null, gdy żadna runda tyle nie daje. */
function planOf(size: number, elimination: Elimination, advance: number): Plan | null {
  if (!Number.isInteger(advance) || advance < 1 || advance >= size) return null;
  const rounds = Math.ceil(Math.log2(size));
  /** Runda, po której bez porażki zostaje tyle drużyn. */
  const roundLeaving = (unbeaten: number) => (Number.isInteger(Math.log2(unbeaten)) ? rounds - Math.log2(unbeaten) : 0);
  if (elimination === 'single') {
    const upper = roundLeaving(advance);
    return upper >= 1 ? { upper, lower: 0, final: false, losersAdvance: false } : null;
  }
  if (rounds < 2) return null;
  if (advance === 1) return { upper: rounds, lower: 2 * (rounds - 1), final: true, losersAdvance: false };
  const losersAdvance = advance % 3 === 0;
  const upper = roundLeaving(advance / (losersAdvance ? 3 : 2));
  return upper >= 2 ? { upper, lower: 2 * (upper - 1) - (losersAdvance ? 1 : 0), final: false, losersAdvance } : null;
}

/** Czy w każdej grupie da się wyłonić tylu awansujących. Grupy różnią się wielkością najwyżej o jedną drużynę. */
export function fitsGroupBrackets(count: number, { elimination, groups, advance }: Pick<GroupBracketsState, 'elimination' | 'groups' | 'advance'>): boolean {
  if (!Number.isInteger(groups) || groups < 1) return false;
  return [Math.floor(count / groups), Math.ceil(count / groups)].every((size) => planOf(size, elimination, advance) !== null);
}

export function createGroupBrackets(options: GroupBracketsOptions): GroupBracketsState {
  const { teams, elimination = 'double', groups, advance, bestOf = 1, openingBestOf = bestOf } = options;
  assertTeams(teams);
  if (teams.length < MIN_TEAMS || teams.length > MAX_TEAMS || !fitsGroupBrackets(teams.length, { elimination, groups, advance })) {
    throw new EngineError('INVALID_CONFIG', 'Groups cannot produce this many advancing teams');
  }
  return {
    format: 'group_brackets', teams: [...teams], elimination, groups, advance, openingBestOf, bestOf, records: {}, withdrawn: [],
  };
}

export function groupBracketMatches(state: GroupBracketsState): GroupBracketMatch[] {
  return splitIntoGroups(state.teams, state.groups).flatMap((teams, index) => {
    const plan = planOf(teams.length, state.elimination, state.advance)!;
    return playBrackets(teams, state, {
      ...plan,
      prefix: `g${index + 1}`,
      bestOf: (bracket, round) => (bracket === 'upper' && round === 1 ? state.openingBestOf : state.bestOf),
    }).map((match) => ({ ...match, group: index + 1 }));
  });
}

export interface GroupBracketStanding {
  team: TeamId;
  group: number;
  seed: number;
  wins: number;
  losses: number;
  /** Miejsce w grupie; drużyny, których nic nie rozdzieliło, mają to samo. */
  place: number;
  status: 'active' | 'advanced' | 'eliminated';
}

/** Grupa po grupie, w każdej od pierwszego miejsca. Awans i odpadnięcie widać od razu, a nie dopiero po fazie. */
export function groupBracketStandings(state: GroupBracketsState): GroupBracketStanding[] {
  const all = groupBracketMatches(state);
  return splitIntoGroups(state.teams, state.groups).flatMap((teams, index) => {
    const { upper, lower, final, losersAdvance } = planOf(teams.length, state.elimination, state.advance)!;
    const matches = all.filter((match) => match.group === index + 1);
    const rows = teams.map((team) => {
      const lost = matches.filter((match) => match.loser === team);
      const beaten = lost.find((match) => match.bracket === 'upper');
      const out = lost.find((match) => match.bracket !== 'upper' || state.elimination === 'single');
      const isSecond = losersAdvance && beaten?.round === upper;
      const isThrough = matches.some((match) => match.winner === team && (final ? match.bracket === 'final'
        : match.round === (match.bracket === 'upper' ? upper : lower)));
      const status: GroupBracketStanding['status'] = out ? 'eliminated' : isThrough || isSecond ? 'advanced' : 'active';
      // Bez porażki, potem przegrany ostatniej rundy wygranych, potem drabinka przegranych i kolejno odpadający.
      const level = out ? (out.bracket === 'final' ? 1000 : out.round) : !beaten ? Infinity : isSecond ? 3000 : 2000;
      const wins = matches.filter((match) => match.status === 'finished' && match.winner === team).length;
      return { team, group: index + 1, seed: state.teams.indexOf(team) + 1, wins, losses: lost.length, status, level };
    });
    // Przed finałem grupy zwycięzca drabinki przegranych ma już porażkę, więc stoi niżej; po wygranej jest pierwszy.
    const winner = final ? matches.find((match) => match.bracket === 'final')!.winner : null;
    const levelOf = (row: (typeof rows)[number]) => (row.team === winner ? Infinity : row.level);
    return rows
      .toSorted((x, y) => (levelOf(x) === levelOf(y) ? x.seed - y.seed : levelOf(y) > levelOf(x) ? 1 : -1))
      .map(({ level: _, ...row }) => {
        const own = levelOf(rows.find((entry) => entry.team === row.team)!);
        return { ...row, place: rows.filter((other) => levelOf(other) > own).length + 1 };
      });
  });
}

export const isGroupBracketsFinished = (state: GroupBracketsState): boolean =>
  groupBracketMatches(state).every((match) => match.status === 'finished' || match.status === 'bye');

export const groupBracketQualifiers = (state: GroupBracketsState, next?: NextStage): TeamId[] =>
  groupQualifiers(groupBracketStandings(state).filter((row) => row.status === 'advanced'), state, next);

function checked(next: GroupBracketsState): GroupBracketsState {
  assertRecordedTeams(next, groupBracketMatches(next));
  return next;
}

export const updateGroupBrackets = (state: GroupBracketsState, matchId: string, action: MatchAction): GroupBracketsState =>
  checked({ ...state, records: applyAction(state, groupBracketMatches(state), matchId, action) });

export const setGroupBracketsWithdrawal = (state: GroupBracketsState, team: TeamId, out: boolean): GroupBracketsState =>
  checked({ ...state, withdrawn: changeWithdrawal(state, state.teams, team, out) });
