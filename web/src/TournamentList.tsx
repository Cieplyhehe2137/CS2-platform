import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TournamentSummary } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { dateParts, statusLabel } from './format.ts';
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
      {entries.map((tournament) => {
        const { day, month, time } = dateParts(tournament.startsAt);
        return (
          <Link key={tournament.slug} to={`/turnieje/${tournament.slug}`} className={`event ${tournament.status}`}>
            <span className="date"><b>{day}</b>{month}</span>
            <span>
              <strong>{tournament.name}</strong>
              <span className="muted small">{time} ·</span>{' '}<span className={`badge ${tournament.status}`}>{statusLabel(tournament)}</span>
            </span>
            <span className="fill">
              {tournament.acceptedTeams} z {tournament.maxTeams} drużyn
              <Pips value={tournament.acceptedTeams} max={tournament.maxTeams} />
            </span>
          </Link>
        );
      })}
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
