import { Link } from 'react-router-dom';
import { MatchGrid, roundsOf, teamNames } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

const STATUS = { active: 'Gra dalej', advanced: 'Awans', eliminated: 'Odpada' };

export function SwissTab(props: PlayProps) {
  const { tournament } = props;
  const stage = tournament.play.find((entry) => entry.format === 'swiss');
  if (!stage) return null;
  const nameOf = teamNames(tournament);
  const teamId = new Map(tournament.registrations.map((entry) => [entry.id, entry.team.id]));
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
            {stage.standings.map((row, index) => (
              <tr key={row.team} className={row.status}>
                <td className="num muted">{index + 1}</td>
                <td><Link to={`/druzyny/${teamId.get(row.team)}`}>{nameOf(row.team)}</Link></td>
                <td className="num">{row.wins}:{row.losses}</td>
                <td className="num">{row.buchholz}</td>
                <td className="status">{STATUS[row.status]}</td>
              </tr>
            ))}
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
