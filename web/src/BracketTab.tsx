import { useState } from 'react';
import { isBracketConfig } from '../../src/shared/tournament.ts';
import { Bracket, bracketColumns, BracketMatch, PickedMatch } from './Bracket.tsx';
import type { Column } from './Bracket.tsx';
import { MatchGrid, roundsOf, teamNames, THIRD_PLACE } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

export function BracketTab(props: PlayProps) {
  const { tournament } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const stage = tournament.play.find((entry) => entry.matches.length > 0 && tournament.stages.some((config) => config.format === entry.format && isBracketConfig(config)));
  if (!stage) return <p className="muted">Drabinka pojawi się, gdy ruszą playoffy.</p>;

  const pick = { selected, onSelect: setSelected, nameOf: teamNames(tournament) };
  const third = stage.matches.find((match) => match.key === THIRD_PLACE);
  const picked = stage.matches.find((match) => match.key === selected);
  const bracket = (label: string, columns: Column[]) => <Bracket label={label} columns={columns} {...pick} />;
  const double = stage.format === 'double_elimination' ? bracketColumns(stage.matches, 'Wielki finał') : null;
  return (
    <section>
      <h2>{stage.position > 1 ? 'Playoffy' : double ? 'Drabinka wygranych' : 'Drabinka'}</h2>
      {double ? (
        <>
          <p className="muted">Kto przegra, spada do drabinki przegranych. Odpada się po drugiej porażce, a wielki finał to jeden mecz bez przewagi.</p>
          {stage.position > 1 && <h3>Drabinka wygranych</h3>}
          {bracket('Drabinka wygranych', double.upper)}
          {stage.position > 1 ? <h3>Drabinka przegranych</h3> : <h2>Drabinka przegranych</h2>}
          {bracket('Drabinka przegranych', double.lower)}
        </>
      ) : bracket('Drabinka', roundsOf(stage).map(({ name, matches }) => ({ name, slots: matches })))}
      {third && <div className="third"><h3>Mecz o 3. miejsce</h3><BracketMatch match={third} {...pick} /></div>}
      {picked
        ? <PickedMatch key={picked.key}><MatchGrid {...props} matches={[{ stage, match: picked }]} labels open /></PickedMatch>
        : <p className="muted small">Kliknij mecz, żeby zobaczyć mapy.</p>}
    </section>
  );
}
