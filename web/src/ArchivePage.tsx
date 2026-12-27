import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { Archive } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { Avatar } from './session.tsx';
import { TournamentCard } from './TournamentCard.tsx';
import { useTitle } from './useTitle.ts';

/** Zakończone turnieje, od ostatniego. */
export function ArchivePage() {
  const [params, setParams] = useSearchParams();
  const query = params.get('q') ?? '';
  const page = Number(params.get('strona')) || 1;
  const [text, setText] = useState(query);
  const [archive, setArchive] = useState<Archive | null>(null);
  const [error, setError] = useState('');
  useTitle('Archiwum turniejów');

  useEffect(() => {
    let current = true;
    setError('');
    api<Archive>('GET', `/archive?${new URLSearchParams({ q: query, page: String(page) })}`).then(
      (found) => current && setArchive(found),
      (cause) => current && setError(messageOf(cause)),
    );
    return () => { current = false; };
  }, [query, page]);

  const open = (q: string, next: number) => {
    setParams({ ...(q && { q }), ...(next > 1 && { strona: String(next) }) });
    window.scrollTo({ top: 0 });
  };
  const search = (event: FormEvent) => { event.preventDefault(); open(text.trim(), 1); };
  return (
    <>
      <p className="kicker">CS2</p>
      <h1>Archiwum turniejów</h1>
      <form className="search" role="search" onSubmit={search}>
        <div className="row">
          <input type="search" aria-label="Nazwa turnieju" placeholder="Nazwa turnieju" value={text} onChange={(e) => setText(e.target.value)} maxLength={60} />
          <button className="quiet">Szukaj</button>
        </div>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {!archive && !error && <p className="muted">Wczytuję…</p>}
      {archive?.tournaments.length === 0 && <p className="muted">{query ? 'Żaden zakończony turniej tak się nie nazywa.' : page > 1 ? 'Dalej nie ma już turniejów.' : 'Nie ma jeszcze zakończonych turniejów.'}</p>}
      {archive && archive.tournaments.length > 0 && (
        <div className="events" style={{ marginTop: 20 }}>
          {archive.tournaments.map((tournament) => (
            <TournamentCard key={tournament.slug} tournament={tournament}>
              {tournament.winner
                ? <span className="row"><Avatar src={tournament.winner.logoUrl} name={tournament.winner.tag} size="small" /><span className="nick">Wygrywa {tournament.winner.name}</span></span>
                : <span className="muted small">Drużyn: {tournament.acceptedTeams}</span>}
            </TournamentCard>
          ))}
        </div>
      )}
      {archive && (page > 1 || archive.more) && (
        <div className="row more">
          <button className="quiet" disabled={page <= 1} onClick={() => open(query, page - 1)}>Nowsze</button>
          <button className="quiet" disabled={!archive.more} onClick={() => open(query, page + 1)}>Starsze</button>
        </div>
      )}
    </>
  );
}
