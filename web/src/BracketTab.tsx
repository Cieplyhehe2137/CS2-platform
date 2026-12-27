import { useState } from 'react';
import type { ReactNode } from 'react';
import { bracketRoundName } from '../../src/shared/play.ts';
import type { MatchView, StageView } from '../../src/shared/play.ts';
import { isBracketConfig } from '../../src/shared/tournament.ts';
import { MatchHead } from './MatchCard.tsx';
import { MatchGrid, roundsOf, teamNames, THIRD_PLACE } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

interface Column {
  name: string;
  /** `null` to miejsce, w którym przez wolne losy nie ma żadnego meczu. */
  slots: (MatchView | null)[];
}

function doubleColumns(stage: StageView): { upper: Column[]; lower: Column[] } {
  const part = (bracket: MatchView['bracket']) => stage.matches.filter((match) => match.bracket === bracket);
  const rounds = Math.max(...part('upper').map((match) => match.round));
  const columns = (bracket: 'upper' | 'lower', count: number, size: (round: number) => number) =>
    Array.from({ length: count }, (_, index): Column => ({
      name: bracketRoundName(index + 1, count),
      slots: Array.from({ length: size(index + 1) }, (_slot, position) =>
        part(bracket).find((match) => match.round === index + 1 && match.position === position + 1) ?? null),
    }));
  return {
    upper: [...columns('upper', rounds, (round) => 2 ** (rounds - round)), { name: 'Wielki finał', slots: part('final') }],
    lower: columns('lower', 2 * (rounds - 1), (round) => 2 ** (rounds - 1 - Math.ceil(round / 2))),
  };
}

/** Większe drabinki zaczynają się od wybranej rundy, bo całe miałyby kilka ekranów wysokości. */
const TALL = 8;

/** Od pierwszej rundy, w której jest jeszcze co grać, ale nie dalej niż od ostatnich ośmiu drużyn. */
function firstInteresting(columns: Column[]): number {
  const open = columns.findIndex(({ slots }) => slots.some((match) => match && match.status !== 'finished' && match.status !== 'bye'));
  const late = columns.findIndex(({ slots }) => slots.length <= TALL / 2);
  return open === -1 ? late : Math.min(open, late);
}

function Bracket({ label, columns, slot }: { label: string; columns: Column[]; slot: (match: MatchView) => ReactNode }) {
  const isTall = columns[0]!.slots.length > TALL;
  // Wybór zostaje przy odświeżaniu, żeby drabinka nie przesuwała się pod ręką.
  const [from, setFrom] = useState(() => (isTall ? firstInteresting(columns) : 0));
  const visible = columns.slice(from);
  return (
    <>
      {isTall && (
        <label className="filter">
          Pokaż od rundy
          <select value={from} onChange={(e) => setFrom(Number(e.target.value))}>
            {columns.slice(0, -1).map(({ name }, index) => <option key={name} value={index}>{name}</option>)}
          </select>
        </label>
      )}
      <div className="bracket" tabIndex={0} role="group" aria-label={`${label}, przewijana w poziomie`}>
        {visible.map(({ name, slots }, index) => (
          // Gdy następna runda ma tyle samo meczów, linie idą prosto zamiast łączyć pary.
          <div key={name} className={`round ${visible[index + 1]?.slots.length === slots.length ? 'straight' : ''}`}>
            <h3>{name}</h3>
            <div className="column">
              {slots.map((match, position) => (
                <div key={position} className={`slot ${match ? '' : 'void'} ${match?.status === 'bye' ? 'bye' : ''}`}>{match && slot(match)}</div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** Wybrany mecz stoi pod drabinką, więc przy wysokiej drabince trzeba do niego przewinąć. */
const reveal = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

export function BracketTab(props: PlayProps) {
  const { tournament } = props;
  const [selected, setSelected] = useState<string | null>(null);
  const stage = tournament.play.find((entry) => entry.matches.length > 0 && tournament.stages.some((config) => config.format === entry.format && isBracketConfig(config)));
  if (!stage) return <p className="muted">Drabinka pojawi się po zakończeniu pierwszej fazy.</p>;

  const nameOf = teamNames(tournament);
  const third = stage.matches.find((match) => match.key === THIRD_PLACE);
  const picked = stage.matches.find((match) => match.key === selected);
  const slot = (match: MatchView) => (
    <button className="match" aria-pressed={match.key === selected} onClick={() => setSelected(match.key === selected ? null : match.key)}>
      <MatchHead match={match} nameOf={nameOf} />
    </button>
  );
  const bracket = (label: string, columns: Column[]) => (
    <Bracket label={label} columns={columns} slot={slot} />
  );
  const double = stage.format === 'double_elimination' ? doubleColumns(stage) : null;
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
      {third && <div className="third"><h3>Mecz o 3. miejsce</h3>{slot(third)}</div>}
      {picked
        ? <div key={picked.key} ref={reveal} className="picked"><h3>Wybrany mecz</h3><MatchGrid {...props} matches={[{ stage, match: picked }]} labels open /></div>
        : <p className="muted small">Kliknij mecz, żeby zobaczyć mapy.</p>}
    </section>
  );
}
