import { useEffect, useState } from 'react';
import { api, messageOf } from './api.ts';

/** Pobiera statystyki i odświeża je, gdy zmieni się `version`. Stare zostają na ekranie do czasu nowych. */
export function useStats<T>(path: string | null, version = ''): { stats: T | null; error: string } {
  const [state, setState] = useState<{ path: string; stats: T | null; error: string } | null>(null);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    api<T>('GET', path).then(
      (stats) => { if (current) setState({ path, stats, error: '' }); },
      (cause) => { if (current) setState((old) => (old?.path === path && old.stats ? old : { path, stats: null, error: messageOf(cause) })); },
    );
    return () => { current = false; };
  }, [path, version]);
  return state?.path === path ? state : { stats: null, error: '' };
}
