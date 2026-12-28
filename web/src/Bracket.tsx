import { useState } from 'react';
import type { ReactNode } from 'react';
import { bracketRoundName, bracketRoundSize, groupBracketMatchName } from '../../src/shared/play.ts';
import type { MatchView } from '../../src/shared/play.ts';
import { MatchHead } from './MatchCard.tsx';

type NameOf = (team: number | null) => string;

export interface Column {
  name: string;
  /** `null` to miejsce, w którym przez wolne losy nie ma żadnego meczu. */
  slots: (MatchView | null)[];
}

/** Kolumny drabinki wygranych i przegranych. Fazę grupową kończy się przed finałem, więc rund może być mniej. */
export function bracketColumns(matches: MatchView[], finalName: string): { upper: Column[]; lower: Column[] } {
  const part = (bracket: MatchView['bracket']) => matches.filter((match) => match.bracket === bracket);
  const opening = part('upper').filter((match) => match.round === 1).length;
  const columns = (bracket: 'upper' | 'lower') => {
    const size = (round: number) => bracketRoundSize(bracket, round, opening);
    const count = Math.max(0, ...part(bracket).map((match) => match.round));
    return Array.from({ length: count }, (_, index): Column => ({
      name: bracketRoundName(index + 1, size(count) === 1 && count > 1 ? count : Infinity),
      slots: Array.from({ length: size(index + 1) }, (_slot, position) =>
        part(bracket).find((match) => match.round === index + 1 && match.position === position + 1) ?? null),
    }));
  };
  const final = part('final');
  return {
    upper: [...columns('upper'), ...(final.length > 0 ? [{ name: finalName, slots: final }] : [])],
    lower: columns('lower'),
  };
}

/** W GSL runda to jeden rodzaj meczu, więc kolumna nosi jego nazwę. */
export const withMatchNames = (columns: Column[], matches: MatchView[]): Column[] => columns.map((column) => {
  const [first] = column.slots.filter((slot) => slot !== null);
  const name = first && groupBracketMatchName(first, matches);
  return name?.startsWith('Mecz') ? { ...column, name } : column;
});

/** Większe drabinki zaczynają się od wybranej rundy, bo całe miałyby kilka ekranów wysokości. */
const TALL = 8;

/** Od pierwszej rundy, w której jest jeszcze co grać, ale nie dalej niż od ostatnich ośmiu drużyn. */
function firstInteresting(columns: Column[]): number {
  const open = columns.findIndex(({ slots }) => slots.some((match) => match && match.status !== 'finished' && match.status !== 'bye'));
  const small = columns.findIndex(({ slots }) => slots.length <= TALL / 2);
  const late = small === -1 ? columns.length - 1 : small;
  return open === -1 ? late : Math.min(open, late);
}

/** Drabinka z meczami do kliknięcia. */
export function Bracket({ label, columns, selected, onSelect, nameOf }: {
  label: string;
  columns: Column[];
  selected: string | null;
  onSelect: (key: string | null) => void;
  nameOf: NameOf;
}) {
  const isTall = columns[0]!.slots.length > TALL;
  // Wybór zostaje przy odświeżaniu, żeby drabinka nie przesuwała się pod ręką.
  const [from, setFrom] = useState(() => (isTall ? firstInteresting(columns) : 0));
  const visible = columns.slice(from);
  return (
    <>
      {isTall && columns.length > 1 && (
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
                <div key={position} className={`slot ${match ? '' : 'void'} ${match?.status === 'bye' ? 'bye' : ''}`}>
                  {match && <BracketMatch match={match} selected={selected} onSelect={onSelect} nameOf={nameOf} />}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

export function BracketMatch({ match, selected, onSelect, nameOf }: {
  match: MatchView;
  selected: string | null;
  onSelect: (key: string | null) => void;
  nameOf: NameOf;
}) {
  return (
    <button className="match" aria-pressed={match.key === selected} onClick={() => onSelect(match.key === selected ? null : match.key)}>
      <MatchHead match={match} nameOf={nameOf} />
    </button>
  );
}

/** Wybrany mecz stoi pod drabinką, więc przy wysokiej drabince trzeba do niego przewinąć. */
const reveal = (element: HTMLElement | null) => element?.scrollIntoView({ block: 'nearest' });

export const PickedMatch = ({ children }: { children: ReactNode }) => (
  <div ref={reveal} className="picked"><h3>Wybrany mecz</h3>{children}</div>
);
