import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { TournamentSummary } from '../../src/shared/tournament.ts';
import { formatDayMonth, formatTime, statusLabel } from './format.ts';

export function TournamentCard({ tournament, children }: { tournament: TournamentSummary; children: ReactNode }) {
  const date = tournament.finishedAt ?? tournament.startsAt;
  return (
    <Link to={`/turnieje/${tournament.slug}`} className={`event ${tournament.status}`}>
      <span className="when"><span className="digits">{formatDayMonth(date)}</span>{formatTime(date)}</span>
      <span className="named">
        {tournament.imageUrl && <img className="cover" src={tournament.imageUrl} alt="" loading="lazy" />}
        <span className="about">
          <strong className="title">{tournament.name}</strong>
          <span className={`badge ${tournament.status}`}>{statusLabel(tournament)}</span>
        </span>
      </span>
      {children}
    </Link>
  );
}
