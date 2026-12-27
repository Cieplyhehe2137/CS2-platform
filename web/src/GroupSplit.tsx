import { Fragment } from 'react';
import { splitIntoGroups } from '../../src/engine/groups.ts';
import { groupName } from '../../src/shared/play.ts';

/** Podgląd grup, które wyjdą z tej kolejności drużyn. */
export function GroupSplit({ names, groups }: { names: string[]; groups: number }) {
  return (
    <>
      <h3>Podział na grupy</h3>
      <p className="muted">Wynika z rozstawienia. Zmieni się, gdy przesuniesz drużyny.</p>
      <dl className="facts">
        {splitIntoGroups(names, groups).map((entries, index) => (
          <Fragment key={index}><dt>{groupName(index + 1)}</dt><dd>{entries.join(', ')}</dd></Fragment>
        ))}
      </dl>
    </>
  );
}
