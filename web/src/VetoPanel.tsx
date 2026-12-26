import { useContext, useState } from 'react';
import type { Side } from '../../src/engine/match.ts';
import type { MatchView } from '../../src/shared/play.ts';
import type { StartingSide, Veto, VetoMap } from '../../src/shared/veto.ts';
import { TeamsContext } from './MatchCard.tsx';
import type { Change } from './MatchCard.tsx';

const TASK = { ban: 'banuje mapę', pick: 'wybiera mapę', side: 'wybiera stronę' };

export function VetoPanel({ match, veto, path, names, canManage, busy, change }: {
  match: MatchView;
  veto: Veto;
  path: string;
  names: [string, string];
  canManage: boolean;
  busy: boolean;
  change: Change;
}) {
  const teams = useContext(TeamsContext);
  // Zaznaczenie dotyczy jednego ruchu, więc po ruchu rywala znika samo.
  const [selection, setSelection] = useState({ step: 0, map: '' });
  const { steps, next, available, maps } = veto;
  const step = steps.length;
  const picked = selection.step === step && available.includes(selection.map) ? selection.map : '';
  const nameOf = (side: Side) => names[side === 'A' ? 0 : 1];
  const tagOf = (side: Side) => teams.get((side === 'A' ? match.teamA : match.teamB)!)?.tag ?? nameOf(side);
  const myTurn = match.status === 'ready' && next !== null && (canManage || next.team === match.mySide);
  const send = (move: string) => change('POST', `${path}/veto`, { step, move });
  const undo = (keep: number) => change('POST', `${path}/veto/undo`, { step, keep });

  const startOf = ({ pickedBy, startsCt }: VetoMap) => (startsCt
    ? `${nameOf(startsCt)} zaczyna w CT`
    : pickedBy || match.bestOf === 1 ? 'strona do wyboru' : 'strony po rundzie nożowej');

  return (
    <div className={next ? 'veto veto-live' : 'veto'}>
      {next && match.status === 'ready' && (
        <p aria-live="polite">
          <strong>{next.team === match.mySide ? 'Twój ruch' : nameOf(next.team)}</strong>
          {next.team === match.mySide ? `: ${{ ban: 'zbanuj mapę', pick: 'wybierz mapę', side: `wybierz stronę na ${next.map}` }[next.type]}`
            : ` ${TASK[next.type]}${next.map ? ` na ${next.map}` : ''}`}
          <span className="muted"> · ruch {step + 1}</span>
        </p>
      )}
      {next && (
        <ul className="map-tiles">
          {[...steps.filter((entry) => entry.type !== 'side').map(({ map }) => map), ...available].sort((a, b) => a.localeCompare(b)).map((map) => {
            const taken = steps.find((entry) => entry.map === map && entry.type !== 'side');
            const text = <><strong>{map}</strong><span>{taken ? `${taken.type === 'ban' ? 'Ban' : 'Wybór'}: ${tagOf(taken.team)}` : maps.some((entry) => entry.map === map) ? 'Gramy' : 'Wolna'}</span></>;
            return (
              <li key={map}>
                {myTurn && next.type !== 'side' && !taken
                  ? <button className="tile" aria-pressed={picked === map} disabled={busy} onClick={() => setSelection({ step, map })}>{text}</button>
                  : <div className={`tile ${taken?.type ?? ''}`}>{text}</div>}
              </li>
            );
          })}
        </ul>
      )}
      {myTurn && next.type !== 'side' && (
        <button disabled={busy || !picked} onClick={() => send(picked)}>
          {next.type === 'ban' ? 'Zbanuj' : 'Wybierz'} {picked || 'mapę'}{canManage && ` za ${nameOf(next.team)}`}
        </button>
      )}
      {myTurn && next.type === 'side' && (
        <div className="map-row">
          {(['CT', 'T'] satisfies StartingSide[]).map((side) => (
            <button key={side} disabled={busy} onClick={() => send(side)}>Start w {side}{canManage && ` za ${nameOf(next.team)}`}</button>
          ))}
        </div>
      )}
      {maps.length > 0 && match.status !== 'finished' && (
        <ol className="veto-maps">
          {maps.map((entry) => (
            <li key={entry.map}>
              <strong>{entry.map}</strong>
              <span className="muted small">{entry.pickedBy ? `wybór ${nameOf(entry.pickedBy)}` : 'została z puli'}, {startOf(entry)}</span>
            </li>
          ))}
        </ol>
      )}
      {!next && (
        <p className="muted small">
          Bany: {steps.filter((entry) => entry.type === 'ban').map((entry) => `${entry.map} (${tagOf(entry.team)})`).join(', ')}
        </p>
      )}
      {canManage && match.status === 'ready' && step > 0 && (
        <div className="map-row">
          <button className="quiet" disabled={busy} onClick={() => undo(step - 1)}>Cofnij ostatni ruch</button>
          <button className="quiet danger" disabled={busy} onClick={() => window.confirm('Zacząć veto tego meczu od nowa?') && undo(0)}>Veto od nowa</button>
        </div>
      )}
    </div>
  );
}
