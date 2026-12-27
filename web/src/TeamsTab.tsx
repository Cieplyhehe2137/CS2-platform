import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { Registration, Tournament } from '../../src/shared/tournament.ts';
import { PlayerLink } from './PlayerLink.tsx';
import { Avatar } from './session.tsx';

export function TeamRow({ entry, seed, actions }: { entry: Registration; seed?: ReactNode; actions?: ReactNode }) {
  return (
    <li className="row">
      {seed}
      <Avatar src={entry.team.logoUrl} name={entry.team.tag} />
      <div className="nick grow">
        <Link to={`/druzyny/${entry.team.id}`}><strong>{entry.team.name}</strong></Link>
        {entry.withdrawn && <span className="muted small"> (wycofana)</span>}
        <div className="muted small">
          {entry.players.map((player) => player.nick + (player.role === 'substitute' ? ' (rez.)' : '')).join(', ')}
        </div>
      </div>
      {actions && <span className="actions">{actions}</span>}
    </li>
  );
}

export function TeamsTab({ tournament }: { tournament: Tournament }) {
  const accepted = tournament.registrations.filter((entry) => entry.status === 'accepted');
  return (
    <section>
      <h2>Drużyny <span className="muted">{accepted.length}/{tournament.maxTeams}</span></h2>
      {accepted.length === 0
        ? <p className="muted">Żadna drużyna nie została jeszcze przyjęta.</p>
        : <p className="muted">W kolejności rozstawienia, ze składami zgłoszonymi do turnieju.</p>}
      <ol className="squads">
        {accepted.map(({ id, team, players, withdrawn }, index) => (
          <li key={id} className="squad">
            <div className="row">
              <Avatar src={team.logoUrl} name={team.tag} />
              <Link className="nick" to={`/druzyny/${team.id}`}>{team.name}</Link>
              <span className="seed" title="Rozstawienie">{index + 1}</span>
            </div>
            {withdrawn && <p className="error small">Wycofana z turnieju</p>}
            <ul>
              {players.map((player) => <li key={player.id}><PlayerLink id={player.id} nick={player.nick} />{player.role === 'substitute' && ' (rezerwa)'}</li>)}
            </ul>
          </li>
        ))}
      </ol>
    </section>
  );
}
