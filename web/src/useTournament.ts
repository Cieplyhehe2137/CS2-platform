import { useCallback, useEffect, useRef, useState } from 'react';
import type { Tournament } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';

const REFRESH_MS = 20_000;
/** Gdy trwa veto, rywale czekają na gotowość albo nasz mecz jest na serwerze, zmiany mają być widoczne prawie od razu. */
const FAST_REFRESH_MS = 3_000;

/** Turniej, który sam się odświeża, dopóki karta jest widoczna i turniej się nie skończył. */
export function useTournament(slug: string, viewerId: number | undefined) {
  const [tournament, setTournament] = useState<Tournament | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Rośnie przy każdej zmianie, żeby spóźnione odświeżenie nie przywróciło starego stanu.
  const version = useRef(0);
  const path = `/tournaments/${encodeURIComponent(slug)}`;

  const update = useCallback((next: Tournament) => {
    // Ten sam obiekt przy braku zmian oszczędza rysowania i nie rusza otwartych formularzy.
    setTournament((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
  }, []);

  useEffect(() => {
    const started = ++version.current;
    setTournament(null);
    setError('');
    api<Tournament>('GET', path).then(
      (found) => { if (version.current === started) setTournament(found); },
      (cause) => { if (version.current === started) setError(messageOf(cause)); },
    );
    return () => { version.current++; };
  }, [path, viewerId]);

  const live = tournament?.status === 'published' || tournament?.status === 'running';
  const hurry = tournament?.play.some((stage) => stage.matches.some(
    ({ status, veto, room, involved, canJudge, game }) => (status === 'ready'
      && (veto?.next ? veto.steps.length > 0 : involved && (room.readyA || room.readyB)))
      || (game !== null && (involved || canJudge)),
  ));
  useEffect(() => {
    if (!live) return;
    const refresh = async () => {
      if (document.hidden) return;
      const started = version.current;
      // Nieudane odświeżenie pomijamy: na ekranie zostają ostatnie znane dane.
      const next = await api<Tournament>('GET', path).catch(() => null);
      if (next && version.current === started) update(next);
    };
    const timer = setInterval(refresh, hurry ? FAST_REFRESH_MS : REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [live, hurry, path, update]);

  /** Wysyła zmianę i zwraca, czy się udała. */
  const change = async (method: string, suffix: string, body?: object): Promise<boolean> => {
    version.current++;
    setBusy(true);
    setError('');
    try {
      const next = await api<Tournament>(method, path + suffix, body);
      version.current++;
      setTournament(next);
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      window.scrollTo({ top: 0 });
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { tournament, error, busy, change, setTournament, setError, path };
}
