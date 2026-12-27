import { Link, useParams } from 'react-router-dom';
import type { PlayerProfile } from '../../src/shared/ranking.ts';
import { CareerTiles, MapRecord, TournamentHistory } from './Career.tsx';
import { Avatar } from './session.tsx';
import { StatsTable } from './StatsTable.tsx';
import { useStats } from './useStats.ts';
import { useTitle } from './useTitle.ts';

export function PlayerPage() {
  const { id = '' } = useParams();
  const { stats: player, error } = useStats<PlayerProfile>(`/players/${encodeURIComponent(id)}`);
  useTitle(player?.nick);
  if (!player) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;
  return (
    <>
      <div className="hero"><div className="row">
        <Avatar src={player.avatar} name={player.nick} size="large" />
        <div className="nick">
          <p className="kicker">Gracz</p>
          <h1>{player.nick}</h1>
          <p><a href={`https://steamcommunity.com/profiles/${player.steamId}`} target="_blank" rel="noreferrer">Profil Steam</a></p>
        </div>
      </div></div>
      <CareerTiles profile={player} />
      {player.teams.length > 0 && (
        <section>
          <h2>Drużyny</h2>
          <ul className="list">
            {player.teams.map((team) => (
              <li key={team.id}><Link to={`/druzyny/${team.id}`} className="row"><Avatar src={team.logoUrl} name={team.tag} /><strong className="nick">{team.name}</strong></Link></li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2>Turnieje</h2>
        <TournamentHistory history={player.history} showTeam />
      </section>
      {player.stats && (
        <section>
          <h2>Statystyki</h2>
          <p className="muted">Mecze turniejowe rozegrane na serwerze CS2.</p>
          <StatsTable players={[player.stats]} label="Statystyki gracza" />
          <h3>Mapy</h3>
          <MapRecord maps={player.maps} />
        </section>
      )}
    </>
  );
}
