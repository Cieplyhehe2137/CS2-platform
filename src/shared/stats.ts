import type { Side } from '../engine/match.ts';

/** Liczby gracza z jednej mapy albo zsumowane z wielu. */
export interface StatLine {
  rounds: number;
  kills: number;
  deaths: number;
  assists: number;
  damage: number;
  headshots: number;
  /** Rundy z dokładnie tyloma zabójstwami. */
  k2: number;
  k3: number;
  k4: number;
  k5: number;
}

export interface PlayerStats extends StatLine {
  id: number;
  nick: string;
  maps: number;
}

export interface TournamentStats {
  /** `team` to id zgłoszenia. */
  players: (PlayerStats & { team: number })[];
}

export interface MatchStats {
  maps: { map: string; players: (PlayerStats & { side: Side })[] }[];
}

export interface TeamStats {
  players: PlayerStats[];
  maps: { map: string; won: number; lost: number }[];
}

export const STAT_KEYS = ['rounds', 'kills', 'deaths', 'assists', 'damage', 'headshots', 'k2', 'k3', 'k4', 'k5'] as const;

export function addLines(a: StatLine, b: StatLine): StatLine {
  return Object.fromEntries(STAT_KEYS.map((key) => [key, a[key] + b[key]])) as unknown as StatLine;
}

export const adr = ({ damage, rounds }: StatLine) => (rounds === 0 ? 0 : damage / rounds);
export const headshotRate = ({ headshots, kills }: StatLine) => (kills === 0 ? 0 : headshots / kills);

/** Znany wzór HLTV Rating 1.0: średni gracz ma 1,00. */
export function rating({ rounds, kills, deaths, k2, k3, k4, k5 }: StatLine): number {
  if (rounds === 0) return 0;
  const k1 = Math.max(0, kills - 2 * k2 - 3 * k3 - 4 * k4 - 5 * k5);
  const killRating = kills / rounds / 0.679;
  const survivalRating = (rounds - deaths) / rounds / 0.317;
  const multiKillRating = (k1 + 4 * k2 + 9 * k3 + 16 * k4 + 25 * k5) / rounds / 1.277;
  return (killRating + 0.7 * survivalRating + multiKillRating) / 2.7;
}

/** Najlepszy rating wśród tych, którzy zagrali co najmniej połowę rund najczęściej grającego. */
export function mvpOf<T extends StatLine>(players: readonly T[]): T | null {
  const most = Math.max(0, ...players.map((player) => player.rounds));
  const eligible = players.filter((player) => player.rounds > 0 && player.rounds * 2 >= most);
  return eligible.toSorted((a, b) => rating(b) - rating(a) || b.kills - a.kills)[0] ?? null;
}
