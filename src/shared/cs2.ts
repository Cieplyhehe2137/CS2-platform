import type { MapScore } from '../engine/match.ts';

/** Zasady i mapy CS2. Silnik ich nie zna, więc inna gra to inny taki plik. */
export const MAPS = [
  'Ancient', 'Anubis', 'Cache', 'Dust II', 'Inferno', 'Mirage', 'Nuke', 'Overpass', 'Train', 'Vertigo',
];

/** Pula turniejowa Valve od lipca 2026: podpowiedź przy zakładaniu turnieju. */
export const ACTIVE_DUTY = ['Ancient', 'Anubis', 'Cache', 'Dust II', 'Inferno', 'Mirage', 'Nuke'];

/** MR12 i dogrywki MR3: 13:0-13:11, potem 16:12-16:14, 19:15-19:17 i tak dalej. */
export function isPossibleScore({ a, b }: MapScore): boolean {
  if (![a, b].every((score) => Number.isInteger(score) && score >= 0)) return false;
  const winner = Math.max(a, b);
  const loser = Math.min(a, b);
  if (winner === 13) return loser <= 11;
  return winner >= 16 && (winner - 16) % 3 === 0 && loser >= winner - 4 && loser <= winner - 2;
}

/** Nazwa pliku mapy na serwerze gry: 'Dust II' to de_dust2. */
export const serverMap = (map: string) => `de_${map === 'Dust II' ? 'dust2' : map.toLowerCase()}`;
