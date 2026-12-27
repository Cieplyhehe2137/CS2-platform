import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { TournamentSummary } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { Pips } from './Pips.tsx';
import { TournamentCard } from './TournamentCard.tsx';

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
        <TournamentCard key={tournament.slug} tournament={tournament}>
          <span className="fill">
            <span className="chip">{tournament.acceptedTeams} z {tournament.maxTeams} drużyn</span>
            <Pips value={tournament.acceptedTeams} max={tournament.maxTeams} />
          </span>
        </TournamentCard>
      ))}
    </div>
  );
  const finished = tournaments.filter((entry) => entry.status === 'finished');
  const current = tournaments.filter((entry) => entry.status !== 'finished').toReversed();
  return (
    <>
      {current.length > 0 && list(current)}
      {finished.length > 0 && <><h3>Ostatnio zakończone</h3>{list(finished)}<p><Link to="/archiwum">Archiwum turniejów</Link></p></>}
    </>
  );
}
