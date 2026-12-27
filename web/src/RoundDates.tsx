import { useState } from 'react';
import type { FormEvent } from 'react';
import { allMatches, byRound, roundLabel } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

/** Jeden termin dla całej kolejki albo rundy. */
export function RoundDates({ tournament, busy, change }: PlayProps) {
  const rounds = [...Map.groupBy(allMatches(tournament)
    .filter(({ match }) => match.status === 'ready' || match.status === 'waiting').sort(byRound), (entry) => roundLabel(tournament, entry))];
  const [picked, setPicked] = useState('');
  const [time, setTime] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  if (rounds.length === 0) return null;
  const [name, matches] = rounds.find(([label]) => label === picked) ?? rounds[0]!;
  const dated = matches.filter(({ match }) => match.scheduledAt).length;
  const chosen = matches.filter(({ match }) => overwrite || !match.scheduledAt);
  const save = (event: FormEvent) => {
    event.preventDefault();
    void change('PUT', `/stages/${matches[0]!.stage.position}/schedule`, {
      matches: chosen.map(({ match }) => match.key), scheduledAt: new Date(time).toISOString(),
    });
  };
  return (
    <details>
      <summary>Termin całej kolejki</summary>
      <form className="card" onSubmit={save}>
        <div className="grid">
          <label>Kolejka albo runda
            <select value={name} onChange={(e) => { setPicked(e.target.value); setOverwrite(false); }}>
              {rounds.map(([label]) => <option key={label}>{label}</option>)}
            </select>
          </label>
          <label>Dzień i godzina<input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} required /></label>
        </div>
        {dated > 0 && (
          <label className="check">
            <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            Zmień też mecze, które mają już termin ({dated})
          </label>
        )}
        <p className="muted small">
          {chosen.length === 0 ? 'Wszystkie mecze mają już termin.' : `Nierozpoczęte mecze, które dostaną ten termin: ${chosen.length}.`}
          {tournament.captainDates && ' Kapitanowie mogą go potem zmienić, jeśli obaj się zgodzą.'}
        </p>
        <button disabled={busy || chosen.length === 0}>Ustaw termin</button>
      </form>
    </details>
  );
}
