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
  return (
    <ul className="list">
      {tournaments.map((tournament) => (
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
}
