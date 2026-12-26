import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TournamentSummary } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { formatDate, statusLabel } from './format.ts';
import { Pips } from './Pips.tsx';

export function TournamentList() {
  const [tournaments, setTournaments] = useState<TournamentSummary[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api<TournamentSummary[]>('GET', '/tournaments').then(setTournaments, (cause) => setError(messageOf(cause)));
  }, []);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!tournaments) return <p className="muted">Wczytuję…</p>;
  if (tournaments.length === 0) return <p className="muted">Nie ma jeszcze żadnego turnieju.</p>;
  const list = (entries: TournamentSummary[]) => (
    <div className="events">
      {entries.map((tournament) => (
          <Link key={tournament.slug} to={`/turnieje/${tournament.slug}`} className={`event ${tournament.status}`}>
            <span className="top"><span className={`badge ${tournament.status}`}>{statusLabel(tournament)}</span>{formatDate(tournament.startsAt)}</span>
            <strong>{tournament.name}</strong>
            <span className="fill">
              <span className="chip">{tournament.acceptedTeams} z {tournament.maxTeams} drużyn</span>
              <Pips value={tournament.acceptedTeams} max={tournament.maxTeams} />
            </span>
          </Link>
      ))}
    </div>
  );
  const finished = tournaments.filter((entry) => entry.status === 'finished');
  const current = tournaments.filter((entry) => entry.status !== 'finished').toReversed();
  return (
    <>
      {current.length > 0 && list(current)}
      {finished.length > 0 && <><h3>Zakończone</h3>{list(finished)}</>}
    </>
  );
}
