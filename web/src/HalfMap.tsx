import type { CSSProperties } from 'react';

/** Kto wygrywa kolejne rundy: mapa 13:9 ze zmianą stron po dwunastej. */
const ROUNDS = 'ABBAABAAABAB' + 'ABAABABABA';
const HALF = 12;
const CELLS = [...Array(HALF * 2).keys()];

const won = (team: 'A' | 'B') => [...ROUNDS].filter((winner) => winner === team).length;

function side(team: 'A' | 'B', round: number): string {
  if (ROUNDS[round] !== team) return '';
  return (team === 'A') === (round < HALF) ? 'ct' : 't';
}

/** Znak strony: tablica wyników, na której drużyna dochodzi do trzynastu. Sama ozdoba. */
export function HalfMap() {
  return (
    <div className="half-map" aria-hidden>
      {(['A', 'B'] as const).flatMap((team) => [
        <div key={team} className="rounds">
          {CELLS.flatMap((round) => [
            round === HALF && <i key="break" className="break" />,
            <i key={round} className={side(team, round)} style={{ '--n': round } as CSSProperties} />,
          ])}
        </div>,
        <span key={`${team}-score`} className={team === 'A' ? 'digits won' : 'digits'}>{won(team)}</span>,
      ])}
    </div>
  );
}
