import { useState } from 'react';
import type { FormEvent } from 'react';
import { ACTIVE_DUTY, MAPS } from '../../src/shared/cs2.ts';
import { PRESETS } from '../../src/shared/presets.ts';
import { allowedTeamCounts } from '../../src/shared/tournament.ts';
import type { StageConfig, Tournament, TournamentSettings } from '../../src/shared/tournament.ts';
import { POOL_SIZE } from '../../src/shared/veto.ts';
import { api, messageOf } from './api.ts';
import { toLocalInput } from './format.ts';
import { DEFAULT_STAGES, fitStages, StagesField } from './StagesField.tsx';

const DAY = 86_400_000;

function eveningIn(days: number): string {
  const date = new Date(Date.now() + days * DAY);
  date.setHours(18, 0, 0, 0);
  return toLocalInput(date);
}

export function TournamentForm({ tournament, onSaved }: {
  tournament?: Tournament;
  onSaved: (tournament: Tournament) => void;
}) {
  const [name, setName] = useState(tournament?.name ?? '');
  const [rules, setRules] = useState(tournament?.rules ?? '');
  const [maxTeams, setMaxTeams] = useState(tournament?.maxTeams ?? 16);
  const [inviteOnly, setInviteOnly] = useState(tournament?.inviteOnly ?? false);
  const [captainDates, setCaptainDates] = useState(tournament?.captainDates ?? true);
  const [endsAt, setEndsAt] = useState(tournament ? toLocalInput(new Date(tournament.registrationEndsAt)) : eveningIn(7));
  const [startsAt, setStartsAt] = useState(tournament ? toLocalInput(new Date(tournament.startsAt)) : eveningIn(8));
  const [draft, setDraft] = useState<StageConfig[]>(tournament?.stages ?? DEFAULT_STAGES);
  const [hasVeto, setHasVeto] = useState(tournament ? tournament.mapPool !== null : true);
  const [pool, setPool] = useState(tournament?.mapPool ?? ACTIVE_DUTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const stages = fitStages(draft);
  const counts = allowedTeamCounts(stages);
  const limit = counts.find((count) => count >= maxTeams) ?? counts.at(-1);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!limit) return;
    if (hasVeto && pool.length !== POOL_SIZE) return setError(`Pula do veta musi mieć ${POOL_SIZE} map, a zaznaczono ${pool.length}.`);
    setBusy(true);
    setError('');
    try {
      const body: TournamentSettings = {
        name, rules, maxTeams: limit, inviteOnly, captainDates, stages, mapPool: hasVeto ? pool : null,
        registrationEndsAt: new Date(inviteOnly ? startsAt : endsAt).toISOString(),
        startsAt: new Date(startsAt).toISOString(),
      };
      onSaved(await (tournament
        ? api<Tournament>('PUT', `/tournaments/${tournament.slug}`, body)
        : api<Tournament>('POST', '/tournaments', body)));
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={save}>
      <label>
        Nazwa turnieju
        <input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={60} required />
      </label>
      <label>
        Gotowy układ, jak na dużych turniejach (opcjonalnie)
        <select value="" onChange={(e) => {
          const preset = PRESETS[Number(e.target.value)]!;
          setDraft(preset.stages);
          setMaxTeams(preset.teams);
        }}>
          <option value="" disabled>Wybierz albo ustaw fazy samodzielnie</option>
          {PRESETS.map((preset, index) => <option key={preset.name} value={index}>{preset.name} ({preset.teams} drużyn{preset.teams % 10 === 2 || preset.teams % 10 === 4 ? 'y' : ''})</option>)}
        </select>
      </label>
      <StagesField stages={stages} onChange={setDraft} />
      <div className="grid">
        <label>
          Limit drużyn
          <select value={limit} disabled={!limit} onChange={(e) => setMaxTeams(Number(e.target.value))}>
            {counts.map((count) => <option key={count}>{count}</option>)}
          </select>
        </label>
        <label>
          Kto może zagrać
          <select value={inviteOnly ? 'invite' : 'open'} onChange={(e) => setInviteOnly(e.target.value === 'invite')}>
            <option value="open">Zgłasza się każda drużyna</option>
            <option value="invite">Tylko zaproszone drużyny</option>
          </select>
        </label>
        {!inviteOnly && (
          <label>
            Koniec zapisów
            <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required />
          </label>
        )}
        <label>
          Start turnieju
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required />
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={captainDates} onChange={(e) => setCaptainDates(e.target.checked)} />
        Kapitanowie mogą sami umówić się na termin meczu
      </label>
      <label className="check">
        <input type="checkbox" checked={hasVeto} onChange={(e) => setHasVeto(e.target.checked)} />
        Veto map na stronie
      </label>
      {hasVeto && (
        <fieldset>
          <legend>Pula map: {pool.length} z {POOL_SIZE}</legend>
          {MAPS.map((map) => (
            <label key={map} className="check">
              <input type="checkbox" checked={pool.includes(map)}
                onChange={(e) => setPool(e.target.checked ? [...pool, map] : pool.filter((entry) => entry !== map))} />
              {map}
            </label>
          ))}
        </fieldset>
      )}
      <label>
        Regulamin
        <textarea value={rules} onChange={(e) => setRules(e.target.value)} rows={8} maxLength={10_000} />
      </label>
      <button disabled={busy || !limit}>{tournament ? 'Zapisz' : 'Utwórz szkic'}</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}
