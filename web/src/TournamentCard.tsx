import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { TournamentSummary } from '../../src/shared/tournament.ts';
import { formatDate, statusLabel } from './format.ts';

export function TournamentCard({ tournament, children }: { tournament: TournamentSummary; children: ReactNode }) {
  return (
    <Link to={`/turnieje/${tournament.slug}`} className={`event ${tournament.status}`}>
      {tournament.imageUrl && <img className="cover" src={tournament.imageUrl} alt="" loading="lazy" />}
      <span className="top"><span className={`badge ${tournament.status}`}>{statusLabel(tournament)}</span>{formatDate(tournament.finishedAt ?? tournament.startsAt)}</span>
      <strong>{tournament.name}</strong>
      {children}
    </Link>
  );
}
