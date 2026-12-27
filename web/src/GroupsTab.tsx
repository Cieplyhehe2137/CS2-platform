import { Link } from 'react-router-dom';
import { groupName } from '../../src/shared/play.ts';
import { MatchGrid, roundsOf } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { Avatar } from './session.tsx';

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

export function GroupsTab(props: PlayProps) {
  const { tournament } = props;
  const stage = tournament.play.find((entry) => entry.format === 'groups');
  const config = tournament.stages.find((entry) => entry.format === 'groups');
  if (!stage || config?.format !== 'groups') return null;
  const teams = new Map(tournament.registrations.map((entry) => [entry.id, entry.team]));
  const single = config.groups === 1;
  const rounds = roundsOf(stage);
  // Przy wielu meczach otwarta jest tylko kolejka, która trwa, a po fazie żadna.
  const isLong = stage.matches.length > 48;
  const current = rounds.find((round) => round.matches.some((match) => match.status !== 'finished'))?.name;
  const hasPlayoffs = tournament.stages.length > 1;
  const status = hasPlayoffs
    ? { active: 'Gra dalej', advanced: 'Awans', eliminated: 'Odpada' }
    : { active: 'Gra dalej', advanced: single ? 'Zwycięzca' : 'Wygrywa grupę', eliminated: 'Koniec gry' };
  return (
    <section>
      <h2>{single ? 'Tabela' : 'Grupy'}</h2>
      <p className="muted">
        {hasPlayoffs && `Do playoffów wchodzi z ${single ? 'tabeli' : 'każdej grupy'}: ${config.advance}. `}
        Przy równej liczbie wygranych decydują mecze między tymi drużynami, potem różnica map, różnica rund i rozstawienie.
      </p>
      <div className="group-tables">
        {[...Map.groupBy(stage.standings, (row) => row.group!)].map(([group, rows]) => (
          <div key={group}>
            {!single && <h3>{groupName(group)}</h3>}
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th className="num">#</th><th>Drużyna</th><th className="num">Bilans</th>
                    {config.bestOf > 1 && <th className="num">Mapy</th>}
                    <th className="num">Rundy</th><th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const team = teams.get(row.team)!;
                    return (
                      <tr key={row.team} className={row.status}>
                        <td className="num muted">{index + 1}</td>
                        <td><span className="row"><Avatar src={team.logoUrl} name={team.tag} size="small" /><Link to={`/druzyny/${team.id}`}>{team.name}</Link></span></td>
                        <td className="num digits">{row.wins}:{row.losses}</td>
                        {config.bestOf > 1 && <td className="num">{signed(row.mapDiff)}</td>}
                        <td className="num">{signed(row.roundDiff)}</td>
                        <td className="status">{status[row.status]}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </div>
      {rounds.map((round) => {
        const grid = <MatchGrid {...props} matches={round.matches.map((match) => ({ stage, match }))} labels={!single} />;
        if (!isLong) return <div key={round.name}><h3>{round.name}</h3>{grid}</div>;
        const finished = round.matches.filter((match) => match.status === 'finished').length;
        return (
          <details key={round.name} open={round.name === current}>
            <summary>{round.name} <span className="muted">{finished}/{round.matches.length}</span></summary>
            {grid}
          </details>
        );
      })}
    </section>
  );
}
