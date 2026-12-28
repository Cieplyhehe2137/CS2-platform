import { useState } from 'react';
import { Link } from 'react-router-dom';
import { groupName } from '../../src/shared/play.ts';
import type { StageView, StandingView } from '../../src/shared/play.ts';
import { isBracketConfig } from '../../src/shared/tournament.ts';
import { Bracket, bracketColumns, PickedMatch, withMatchNames } from './Bracket.tsx';
import { MatchGrid, stageName, teamNames } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { Avatar } from './session.tsx';

/** Przy większej liczbie grup rozwija się tylko wybrane, bo każda ma własną drabinkę. */
const MANY_GROUPS = 4;

/** Wspólne miejsce to np. 3–4. */
function placeOf(row: StandingView, rows: StandingView[]): string {
  const shared = rows.filter((other) => other.place === row.place).length;
  return shared === 1 ? String(row.place) : `${row.place}–${row.place! + shared - 1}`;
}

/** Faza, w której każda grupa ma własną drabinkę, np. GSL albo kwalifikacje. */
export function GroupBracketsStage({ stage, ...props }: PlayProps & { stage: StageView }) {
  const { tournament } = props;
  const config = tournament.stages[stage.position - 1];
  if (config?.format !== 'group_brackets') return null;
  const single = config.groups === 1;
  const next = tournament.stages[stage.position];
  const goal = !next ? 'Awansuje' : `Do ${isBracketConfig(next) ? 'playoffów' : 'następnej fazy'} wchodzi`;
  return (
    <section>
      <h2>{stageName(tournament, stage)}</h2>
      <p className="muted">
        {config.elimination === 'double' ? 'Kto przegra, spada do drabinki przegranych, a odpada po drugiej porażce. ' : 'Kto przegra, odpada. '}
        {goal}{single ? '' : ' z każdej grupy'}: {config.advance}.
      </p>
      {[...Map.groupBy(stage.standings, (row) => row.group!)].map(([group, rows]) => {
        const content = <Group {...props} stage={stage} group={group} rows={rows} />;
        if (single) return <div key={group}>{content}</div>;
        if (config.groups <= MANY_GROUPS) return <div key={group}><h3>{groupName(group)}</h3>{content}</div>;
        return <details key={group}><summary>{groupName(group)} <span className="muted">{rows.filter((row) => row.status === 'advanced').length}/{config.advance} awansów</span></summary>{content}</details>;
      })}
    </section>
  );
}

const STATUS = { active: 'Gra dalej', advanced: 'Awans', eliminated: 'Odpada' };

function Group({ stage, group, rows, ...props }: PlayProps & { stage: StageView; group: number; rows: StandingView[] }) {
  const { tournament } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const teams = new Map(tournament.registrations.map((entry) => [entry.id, entry.team]));
  const matches = stage.matches.filter((match) => match.group === group);
  const { upper, lower } = bracketColumns(matches, 'Finał');
  const picked = matches.find((match) => match.key === selected);
  const pick = { selected, onSelect: setSelected, nameOf: teamNames(tournament) };
  const played = rows.some((row) => row.wins + row.losses > 0);
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead><tr><th className="num">#</th><th>Drużyna</th><th className="num">Bilans</th><th>Status</th></tr></thead>
          <tbody>
            {rows.map((row) => {
              const team = teams.get(row.team)!;
              return (
                <tr key={row.team} className={row.status}>
                  <td className="num muted">{played && row.status !== 'active' ? placeOf(row, rows) : '–'}</td>
                  <td><span className="row"><Avatar src={team.logoUrl} name={team.tag} size="small" /><Link to={`/druzyny/${team.id}`}>{team.name}</Link></span></td>
                  <td className="num digits">{row.wins}:{row.losses}</td>
                  <td className="status">{STATUS[row.status]}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="group-brackets">
        {lower.length > 0 && <h4>Drabinka wygranych</h4>}
        <Bracket label={lower.length > 0 ? 'Drabinka wygranych' : 'Drabinka'} columns={withMatchNames(upper, matches)} {...pick} />
        {lower.length > 0 && <><h4>Drabinka przegranych</h4><Bracket label="Drabinka przegranych" columns={withMatchNames(lower, matches)} {...pick} /></>}
      </div>
      {picked && <PickedMatch key={picked.key}><MatchGrid {...props} matches={[{ stage, match: picked }]} labels open /></PickedMatch>}
    </>
  );
}
