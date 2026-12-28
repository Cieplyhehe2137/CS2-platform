import { useState } from 'react';
import { splitIntoGroups } from '../../src/engine/groups.ts';
import { bracketOrder } from '../../src/engine/single-elimination.ts';
import { groupName } from '../../src/shared/play.ts';
import type { Tournament } from '../../src/shared/tournament.ts';
import { teamNames } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

/** Zamienia drużyny miejscami w drabince albo w grupach; zapis dopiero po obejrzeniu całości. */
export function PairsEditor({ tournament, arrangement, busy, change }: PlayProps & {
  arrangement: NonNullable<Tournament['arrangement']>;
}) {
  const { stage, teams, locked } = arrangement;
  const nameOf = teamNames(tournament);
  const [order, setOrder] = useState(teams);
  const [picked, setPicked] = useState<number | null>(null);
  const config = tournament.stages[stage - 1]!;
  const changed = order.some((team, index) => team !== teams[index]);
  const pick = (team: number) => {
    if (picked === null || picked === team) return setPicked(picked === team ? null : team);
    setOrder(order.map((entry) => (entry === picked ? team : entry === team ? picked : entry)));
    setPicked(null);
  };
  const button = (team: number) => (
    <button key={team} className="quiet" aria-pressed={picked === team} disabled={busy || locked.includes(team)} onClick={() => pick(team)}>
      {nameOf(team)}
    </button>
  );
  const hasGroups = config.format === 'groups' || config.format === 'group_brackets';
  const pairsOf = (entries: number[]) => {
    const seats = bracketOrder(2 ** Math.ceil(Math.log2(entries.length))).map((seed) => entries[seed - 1]);
    return seats.flatMap((team, index) => (index % 2 === 0 ? [[team!, seats[index + 1]] as const] : [])).map(([a, b]) => (
      <div className="pair" key={a}>{button(a)} - {b === undefined ? <span className="muted">wolny los</span> : button(b)}</div>
    ));
  };
  return (
    <details>
      <summary>Zmiana par{changed && ' (niezapisana)'}</summary>
      <p className="muted">
        Kliknij dwie drużyny, żeby zamienić je miejscami.
        {config.format === 'groups'
          ? ' Zamiana w tej samej grupie zmienia tylko kolejność jej meczów. Drużyna, która zaczęła już grać, zostaje na miejscu.'
          : ' Dalsze rundy wynikają z wyników. Drużyna, która zaczęła już grać, zostaje na miejscu.'}
      </p>
      {!hasGroups ? pairsOf(order) : splitIntoGroups(order, config.groups).map((entries, index) => (config.format === 'groups'
        ? <div className="pair" key={index}><strong>{groupName(index + 1)}</strong>{entries.map(button)}</div>
        : <div key={index}>{config.groups > 1 && <strong>{groupName(index + 1)}</strong>}{pairsOf(entries)}</div>
      ))}
      {changed && (
        <>
          <p>Terminy meczów zostaną na swoich miejscach. Rozpoczęte veto, gotowość, propozycje terminów i dane serwera przepadną w meczach, w których zmienią się drużyny.</p>
          <div className="row wrap">
            <button disabled={busy} onClick={() => change('PUT', '/arrangement', { stage, from: teams, to: order })}>Zapisz pary</button>
            <button className="quiet" disabled={busy} onClick={() => { setOrder(teams); setPicked(null); }}>Cofnij zmiany</button>
          </div>
        </>
      )}
    </details>
  );
}
