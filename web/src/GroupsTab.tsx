import { Link } from 'react-router-dom';
import { groupName } from '../../src/shared/play.ts';
import type { StageView } from '../../src/shared/play.ts';
import { isBracketConfig } from '../../src/shared/tournament.ts';
import { GroupBracketsStage } from './GroupBracketsStage.tsx';
import { MatchGrid, roundsOf, stageName } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { Avatar } from './session.tsx';

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

/** Najpierw faza, która trwa. */
export const GroupsTab = (props: PlayProps) => props.tournament.play.filter((stage) => stage.format === 'groups' || stage.format === 'group_brackets').toReversed()
  .map((stage) => (stage.format === 'groups'
    ? <GroupStage key={stage.position} {...props} stage={stage} /> : <GroupBracketsStage key={stage.position} {...props} stage={stage} />));

function GroupStage({ stage, ...props }: PlayProps & { stage: StageView }) {
  const { tournament } = props;
  const config = tournament.stages[stage.position - 1];
  if (config?.format !== 'groups') return null;
  const teams = new Map(tournament.registrations.map((entry) => [entry.id, entry.team]));
  const single = config.groups === 1;
  const rounds = roundsOf(stage);
  // Przy wielu meczach otwarta jest tylko kolejka, która trwa, a po fazie żadna.
  const isLong = stage.matches.length > 48;
  const current = rounds.find((round) => round.matches.some((match) => match.status !== 'finished'))?.name;
  const next = tournament.stages[stage.position];
  const status = next
    ? { active: 'Gra dalej', advanced: 'Awans', eliminated: 'Odpada' }
    : { active: 'Gra dalej', advanced: single ? 'Zwycięzca' : 'Wygrywa grupę', eliminated: 'Koniec gry' };
  return (
    <section>
      <h2>{single ? stageName(tournament, stage).replace('Grupy', 'Tabela') : stageName(tournament, stage)}</h2>
      <p className="muted">
        {next && `Do ${isBracketConfig(next) ? 'playoffów' : 'następnej fazy'} wchodzi z ${single ? 'tabeli' : 'każdej grupy'}: ${config.advance}. `}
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
