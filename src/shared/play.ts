import type { BestOf, MatchResult, MatchStatus, Side } from '../engine/match.ts';
import type { StageConfig } from './tournament.ts';
import type { Veto } from './veto.ts';

/** Drużyny w meczach i tabeli są wskazane przez id zgłoszenia. */
export interface MatchView {
  key: string;
  round: number;
  position: number;
  /** Numer grupy od 1; null poza fazą grupową. */
  group: number | null;
  /** Część Double Elimination, w której `round` liczy się osobno; null w innych formatach. */
  bracket: 'upper' | 'lower' | 'final' | null;
  bestOf: BestOf;
  teamA: number | null;
  teamB: number | null;
  status: MatchStatus;
  result: MatchResult | null;
  winner: number | null;
  /** Walkower po wycofaniu drużyny. */
  automatic: boolean;
  scheduledAt: string | null;
  /** Czy oglądający kapitan może teraz zaproponować termin. */
  canPropose: boolean;
  /** Termin, na który nie odpowiedział jeszcze rywal; widzą go gracze meczu i sędziowie. */
  proposal: { side: Side; scheduledAt: string } | null;
  /** Strona, której kapitanem jest oglądający. */
  mySide: Side | null;
  /** Czy oglądający może wpisywać wynik i rozstrzygać: organizator albo sędzia spoza obu drużyn. */
  canJudge: boolean;
  /** Zgłoszony wynik; widzą go organizator, sędziowie i kapitanowie meczu. */
  report: ReportView | null;
  /** Czy oglądający gra w tym meczu albo jest kapitanem jednej z drużyn. */
  involved: boolean;
  room: RoomView;
  /** Widoczne dla wszystkich; null, gdy tego meczu veto nie dotyczy. */
  veto: Veto | null;
  /** Mecz wczytany na serwer CS2; wynik na żywo widzą wszyscy. */
  game: GameView | null;
  /** Czy są statystyki graczy z tego meczu. */
  hasStats: boolean;
}

export interface GameView {
  /** `ended`: serwer skończył, ale strona nie ma pewnego wyniku i musi go wpisać człowiek. */
  phase: 'loaded' | 'live' | 'ended';
  paused: boolean;
  /** Mapy, na których padła już runda, w kolejności grania; ostatnia jest bieżąca. */
  maps: { map: string; a: number; b: number }[];
  /** Tylko dla sędziów: wyniki, do których można cofnąć bieżącą mapę. */
  restorable: { round: number; a: number; b: number }[];
}

/** Polecenia sędziego dla serwera CS2. */
export type ServerAction = 'start' | 'pause' | 'unpause' | 'restore' | 'say' | 'end';
export const MAX_SAY = 120;

export interface RoomView {
  readyA: boolean;
  readyB: boolean;
  streamUrl: string | null;
  /** Tylko dla graczy obu drużyn i sędziów, do końca meczu. */
  server: { address: string; password: string } | null;
  /** Otwarte wezwanie sędziego; tylko dla kapitanów meczu i sędziów. */
  call: { side: Side; note: string } | null;
}

export interface ReportView {
  id: number;
  side: Side;
  result: MatchResult;
  disputed: boolean;
  note: string;
}

export interface StandingView {
  team: number;
  wins: number;
  losses: number;
  /** Tylko Swiss. */
  buchholz: number;
  /** Poniższe tylko w fazie grupowej. */
  group: number | null;
  mapDiff: number;
  roundDiff: number;
  /** Tylko w grupach z drabinką: miejsce w grupie, może być wspólne. */
  place?: number;
  status: 'active' | 'advanced' | 'eliminated';
}

export interface StageView {
  position: number;
  format: StageConfig['format'];
  matches: MatchView[];
  /** W kolejności tabeli; w fazie grupowej grupa po grupie. */
  standings: StandingView[];
}

export interface RoundProposalView {
  round: number;
  pairs: [number, number][];
  rematches: [number, number][];
}

export interface HistoryEntry {
  id: number;
  actor: string;
  action: string;
  details: {
    stage?: number;
    match?: string;
    round?: number;
    teams?: string[];
    before?: MatchResult | null;
    after?: MatchResult | null;
    note?: string;
    scheduledAt?: string | null;
    /** Obecne nicki graczy, których dotyczy wpis. */
    players?: string[];
  };
  createdAt: string;
}

/** Rundy w meczu na jednej mapie, a w dłuższym wygrane mapy; null przy walkowerze i bez wyniku. */
export function seriesScore(result: MatchResult | null): [number, number] | null {
  if (result?.kind !== 'played') return null;
  const [first] = result.maps;
  if (result.maps.length === 1) return [first!.a, first!.b];
  return [result.maps.filter(({ a, b }) => a > b).length, result.maps.filter(({ a, b }) => b > a).length];
}

/** Kolejność grania w fazie. W Double Elimination obie drabinki idą równolegle. */
export function playOrder({ bracket, round }: { bracket?: MatchView['bracket']; round: number }): number {
  if (bracket === 'final') return 1000;
  if (bracket === 'lower') return round + 1;
  return bracket === 'upper' ? Math.max(1, 2 * round - 2) : round;
}

/** 1 to grupa A. */
export const groupName = (group: number) => `Grupa ${String.fromCharCode(64 + group)}`;

/** Runda jednej z drabinek Double Elimination. */
export const bracketRoundName = (round: number, rounds: number) => (round === rounds ? 'Finał drabinki' : `Runda ${round}`);

/** Tyle meczów ma runda drabinki, w której pierwsza runda wygranych ma ich `opening`. */
export const bracketRoundSize = (bracket: 'upper' | 'lower', round: number, opening: number) =>
  opening / 2 ** (bracket === 'upper' ? round - 1 : Math.ceil(round / 2));

/**
 * Nazwa meczu w grupie z drabinką; `matches` to mecze tej samej grupy.
 * Cztery drużyny i dwa awanse to układ GSL, w którym każdy mecz ma swoją nazwę.
 */
export function groupBracketMatchName({ bracket, round }: MatchView, matches: readonly MatchView[]): string {
  if (bracket !== 'upper' && bracket !== 'lower') return 'Finał grupy';
  const of = (part: MatchView['bracket']) => matches.filter((other) => other.bracket === part);
  const rounds = (part: MatchView['bracket']) => Math.max(0, ...of(part).map((other) => other.round));
  const opening = of('upper').filter((other) => other.round === 1).length;
  if (opening === 2 && rounds('lower') === 2 && of('final').length === 0) {
    return { upper: ['Mecz otwarcia', 'Mecz wygranych'], lower: ['Mecz o przetrwanie', 'Mecz decydujący'] }[bracket][round - 1]!;
  }
  const isLast = round > 1 && round === rounds(bracket) && bracketRoundSize(bracket, round, opening) === 1;
  if (rounds('lower') === 0) return isLast ? 'Finał' : `Runda ${round}`;
  const part = bracket === 'upper' ? 'wygranych' : 'przegranych';
  return isLast ? `Finał drabinki ${part}` : `Drabinka ${part}, runda ${round}`;
}

export function roundName(format: StageConfig['format'], round: number, rounds: number): string {
  if (format === 'swiss') return `Runda ${round}`;
  if (format === 'groups') return `Kolejka ${round}`;
  return ['Finał', 'Półfinały', 'Ćwierćfinały'][rounds - round] ?? `1/${2 ** (rounds - round)} finału`;
}
