import { useState } from 'react';
import type { FormEvent } from 'react';
import type { MatchView } from '../../src/shared/play.ts';
import { formatDate, toLocalInput } from './format.ts';
import type { Change } from './MatchCard.tsx';

/** Kapitanowie umawiają się na termin: jeden proponuje, drugi przyjmuje albo podaje inny. */
export function MatchDate({ match, path, names, busy, change }: {
  match: MatchView; path: string; names: [string, string]; busy: boolean; change: Change;
}) {
  const { proposal, canPropose, mySide } = match;
  if (!proposal && !canPropose) return null;
  const isMine = proposal?.side === mySide;
  const form = <ProposalForm key={JSON.stringify([proposal, match.scheduledAt])} from={proposal?.scheduledAt ?? match.scheduledAt} busy={busy}
    label={proposal ? 'Zaproponuj inny termin' : match.scheduledAt ? 'Zaproponuj zmianę terminu' : 'Zaproponuj termin'}
    onSend={(scheduledAt) => change('PUT', `${path}/proposal`, { scheduledAt })} />;
  if (!proposal) return form;
  return (
    <div className="proposal">
      <p>
        {isMine ? 'Wasza propozycja terminu: ' : `${names[proposal.side === 'A' ? 0 : 1]} proponuje termin: `}
        <strong>{formatDate(proposal.scheduledAt)}</strong>.
        {isMine && ' Czekamy na odpowiedź rywali.'}
      </p>
      {canPropose && (
        <>
          <div className="map-row">
            {isMine
              ? <button className="quiet" disabled={busy} onClick={() => change('DELETE', `${path}/proposal`)}>Wycofaj propozycję</button>
              : <button disabled={busy} onClick={() => change('POST', `${path}/proposal/accept`, { scheduledAt: proposal.scheduledAt })}>Przyjmij termin</button>}
          </div>
          {form}
        </>
      )}
    </div>
  );
}

function ProposalForm({ from, label, busy, onSend }: {
  from: string | null; label: string; busy: boolean; onSend: (scheduledAt: string) => void;
}) {
  const [time, setTime] = useState(from ? toLocalInput(new Date(from)) : '');
  const send = (event: FormEvent) => { event.preventDefault(); onSend(new Date(time).toISOString()); };
  return (
    <details>
      <summary>{label}</summary>
      <form className="map-row" onSubmit={send}>
        <label>Dzień i godzina <input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} required /></label>
        <button className="quiet" disabled={busy}>Wyślij rywalom</button>
      </form>
    </details>
  );
}
