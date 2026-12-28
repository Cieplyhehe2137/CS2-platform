import type { CSSProperties } from 'react';

/** Więcej pól zlewa się w kropki, więc długi pasek pokazuje tylko proporcję. */
const MOST = 24;
const PROPORTION = 16;

/** Pasek pól: `value` wypełnionych z `max`. Ozdoba, więc liczba musi stać obok jako tekst. */
export function Pips({ value, max, className = '' }: { value: number; max: number; className?: string }) {
  const cells = max > MOST ? PROPORTION : max;
  const filled = Math.floor(value * cells / max);
  return (
    <span className={`pips ${className}`} aria-hidden>
      {Array.from({ length: cells }, (_, index) => (
        <i key={index} className={index < filled ? 'on' : ''} style={{ '--n': index } as CSSProperties} />
      ))}
    </span>
  );
}
