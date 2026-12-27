import type { Place } from '../engine/placement.ts';
import type { MemberRole, TeamSummary } from './api.ts';
import type { PlayerStats } from './stats.ts';
import type { TournamentStatus } from './tournament.ts';

/** Tyle punktów za każdą drużynę w turnieju dostaje zwycięzca. */
export const POINTS_PER_TEAM = 10;
/** Jaką część punktów zwycięzcy daje miejsce: do którego włącznie i ile. */
export const SHARES: readonly (readonly [upTo: number, share: number])[] = [
  [1, 1], [2, 0.65], [3, 0.45], [4, 0.35], [8, 0.2], [16, 0.1], [32, 0.05], [64, 0.02],
];
export const RANKING_MONTHS = 12;
/** Od tylu map gracz wchodzi do rankingu statystyk. */
export const MIN_RANKED_MAPS = 3;

/** Dzielone miejsce daje średnią z całego przedziału. Bez wygranego meczu punktów nie ma. */
export function pointsFor({ from, to }: Place, teams: number, won: number): number {
  if (won === 0) return 0;
  let sum = 0;
  for (let place = from; place <= to; place++) sum += SHARES.find(([upTo]) => place <= upTo)?.[1] ?? 0;
  return Math.max(1, Math.round((sum / (to - from + 1)) * teams * POINTS_PER_TEAM));
}

export type RankingKind = 'teams' | 'players' | 'stats';
export type RankingPeriod = 'year' | 'all';

/** Dorobek z zakończonych i trwających turniejów. */
export interface Tally {
  tournaments: number;
  titles: number;
  won: number;
  lost: number;
}

export interface RankingEntry extends Tally {
  id: number;
  name: string;
  /** Tag drużyny albo nick, do zastępczego obrazka. */
  short: string;
  image: string | null;
  /** Przy równej liczbie punktów to samo miejsce. */
  position: number;
  points: number;
}

export interface PastTournament {
  slug: string;
  name: string;
  status: TournamentStatus;
  startsAt: string;
  /** Czy liczy się do rankingu. */
  ranked: boolean;
  team: TeamSummary;
  /** Rola gracza w składzie; null w profilu drużyny. */
  role: MemberRole | null;
  /** Ile drużyn grało; null przed startem. */
  teams: number | null;
  /** Dopiero po końcu turnieju. */
  place: Place | null;
  won: number;
  lost: number;
  points: number;
}

export interface PastMatch {
  tournament: { slug: string; name: string };
  opponent: TeamSummary | null;
  won: boolean;
  /** Nasz wynik i wynik rywala; null przy walkowerze. */
  score: [number, number] | null;
}

interface Profile {
  /** Miejsce i punkty z ostatnich 12 miesięcy; null poza rankingiem. */
  ranking: { position: number; points: number } | null;
  record: Tally;
  /** Od najnowszego. */
  history: PastTournament[];
}

export interface TeamProfile extends Profile {
  matches: PastMatch[];
}

export interface PlayerProfile extends Profile {
  id: number;
  nick: string;
  avatar: string | null;
  steamId: string;
  teams: TeamSummary[];
  /** Z meczów na serwerze CS2; null, gdy takich nie było. */
  stats: PlayerStats | null;
  maps: { map: string; won: number; lost: number }[];
}
