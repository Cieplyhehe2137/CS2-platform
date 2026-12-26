import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TournamentSummary } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { formatDate, statusLabel } from './format.ts';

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
    <ul className="list">
      {entries.map((tournament) => (
        <li key={tournament.slug}>
          <Link to={`/turnieje/${tournament.slug}`} className="row wrap">
            <strong className="nick">{tournament.name}</strong>
            <span className="badge">{statusLabel(tournament)}</span>
            <span className="muted end">
              {formatDate(tournament.startsAt)} · {tournament.acceptedTeams}/{tournament.maxTeams} drużyn
            </span>
          </Link>
        </li>
      ))}
    </ul>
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
