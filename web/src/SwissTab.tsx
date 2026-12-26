import { Link } from 'react-router-dom';
import { Avatar } from './session.tsx';
import { MatchGrid, roundsOf } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

const STATUS = { active: 'Gra dalej', advanced: 'Awans', eliminated: 'Odpada' };

export function SwissTab(props: PlayProps) {
  const { tournament } = props;
  const stage = tournament.play.find((entry) => entry.format === 'swiss');
  if (!stage) return null;
  const teams = new Map(tournament.registrations.map((entry) => [entry.id, entry.team]));
  const target = stage.standings.length === 16 ? 3 : 2;
  return (
    <section>
      <h2>Tabela Swiss</h2>
      <p className="muted">Awans dają {target} wygrane, a {target} porażki eliminują. Buchholz to suma bilansów rywali: im wyższy, tym trudniejsza droga.</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th className="num">#</th><th>Drużyna</th><th className="num">Bilans</th><th className="num">Buchholz</th><th>Status</th></tr>
          </thead>
          <tbody>
            {stage.standings.map((row, index) => {
              const team = teams.get(row.team)!;
              return (
              <tr key={row.team} className={row.status}>
                <td className="num muted">{index + 1}</td>
                <td><span className="row"><Avatar src={team.logoUrl} name={team.tag} size="small" /><Link to={`/druzyny/${team.id}`}>{team.name}</Link></span></td>
                <td className="num digits">{row.wins}:{row.losses}</td>
                <td className="num">{row.buchholz}</td>
                <td className="status">{STATUS[row.status]}</td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {stage.matches.length === 0 && <p className="muted">Organizator układa pierwszą rundę.</p>}
      {roundsOf(stage).toReversed().map((round) => (
        <div key={round.name}>
          <h3>{round.name}</h3>
          <MatchGrid {...props} matches={round.matches.map((match) => ({ stage, match }))} />
        </div>
      ))}
    </section>
  );
}
