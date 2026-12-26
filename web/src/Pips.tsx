import type { CSSProperties } from 'react';

/** Pasek pól: `value` wypełnionych z `max`. Ozdoba, więc liczba musi stać obok jako tekst. */
export function Pips({ value, max, className = '' }: { value: number; max: number; className?: string }) {
  return (
    <span className={`pips ${className}`} aria-hidden>
      {Array.from({ length: max }, (_, index) => (
        <i key={index} className={index < value ? 'on' : ''} style={{ '--n': index } as CSSProperties} />
      ))}
    </span>
  );
}
