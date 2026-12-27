import { Link } from 'react-router-dom';
import { adr, mvpOf } from '../../src/shared/stats.ts';
import type { TournamentStats } from '../../src/shared/stats.ts';
import type { Tournament } from '../../src/shared/tournament.ts';
import { PlayerLink } from './PlayerLink.tsx';
import { Avatar } from './session.tsx';
import { formatRating, StatsTable } from './StatsTable.tsx';
import { useStats } from './useStats.ts';

export function StatsTab({ tournament }: { tournament: Tournament }) {
  const finished = tournament.play.flatMap((stage) => stage.matches).filter((match) => match.status === 'finished' && match.hasStats);
  const version = JSON.stringify(finished.map((match) => match.result));
  const { stats, error } = useStats<TournamentStats>(`/tournaments/${encodeURIComponent(tournament.slug)}/stats`, version);
  if (!stats) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;

  const teams = new Map(tournament.registrations.map((entry) => [entry.id, entry.team]));
  const mvp = mvpOf(stats.players);
  const mvpTeam = mvp && teams.get(mvp.team);
  return (
    <section>
      <h2>Statystyki</h2>
      {!mvp && <p className="muted">Pojawią się po pierwszym zakończonym meczu na serwerze CS2.</p>}
      {mvp && (
        <>
          <div className="podium">
            {mvpTeam && <Avatar src={mvpTeam.logoUrl} name={mvpTeam.tag} size="large" />}
            <div className="grow">
              <p>{tournament.status === 'finished' ? 'MVP turnieju' : 'Na czele wyścigu o MVP'}</p>
              <p className="champion"><PlayerLink id={mvp.id} nick={mvp.nick} /></p>
              {mvpTeam && <p>{mvpTeam.name}</p>}
            </div>
            <p>Rating <strong>{formatRating(mvp)}</strong><br />ADR <strong>{adr(mvp).toFixed(1).replace('.', ',')}</strong></p>
          </div>
          <StatsTable players={stats.players} label="Ranking graczy" ranked detail={(player) => {
            const team = teams.get(player.team);
            return team && <Link to={`/druzyny/${team.id}`}>{team.name}</Link>;
          }} />
          <p className="muted small">
            Liczą się zakończone mecze rozegrane na serwerze CS2. Rating to publiczny wzór HLTV 1.0, w którym średni gracz ma 1,00.
            MVP to najwyższy rating wśród graczy, którzy zagrali co najmniej połowę rund najczęściej grającego.
          </p>
        </>
      )}
    </section>
  );
}
