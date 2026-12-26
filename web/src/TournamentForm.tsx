import { useState } from 'react';
import type { FormEvent } from 'react';
import type { BestOf } from '../../src/engine/match.ts';
import { ACTIVE_DUTY, MAPS } from '../../src/shared/cs2.ts';
import { allowsTeamCount, MAX_TEAMS, MIN_TEAMS } from '../../src/shared/tournament.ts';
import type { StageConfig, Tournament, TournamentSettings } from '../../src/shared/tournament.ts';
import { POOL_SIZE } from '../../src/shared/veto.ts';
import { api, messageOf } from './api.ts';
import { toLocalInput } from './format.ts';

const DAY = 86_400_000;
const COUNTS = Array.from({ length: MAX_TEAMS - MIN_TEAMS + 1 }, (_, i) => MIN_TEAMS + i);

function eveningIn(days: number): string {
  const date = new Date(Date.now() + days * DAY);
  date.setHours(18, 0, 0, 0);
  return toLocalInput(date);
}

export function TournamentForm({ tournament, onSaved }: {
  tournament?: Tournament;
  onSaved: (tournament: Tournament) => void;
}) {
  const savedSwiss = tournament?.stages.find((stage) => stage.format === 'swiss');
  const savedBracket = tournament?.stages.find((stage) => stage.format === 'single_elimination');
  const [name, setName] = useState(tournament?.name ?? '');
  const [rules, setRules] = useState(tournament?.rules ?? '');
  const [maxTeams, setMaxTeams] = useState(tournament?.maxTeams ?? 16);
  const [endsAt, setEndsAt] = useState(tournament ? toLocalInput(new Date(tournament.registrationEndsAt)) : eveningIn(7));
  const [startsAt, setStartsAt] = useState(tournament ? toLocalInput(new Date(tournament.startsAt)) : eveningIn(8));
  const [hasSwiss, setHasSwiss] = useState(tournament ? !!savedSwiss : true);
  const [hasBracket, setHasBracket] = useState(tournament ? !!savedBracket : true);
  const [swissBo, setSwissBo] = useState<BestOf>(savedSwiss?.bestOf ?? 1);
  const [decidingBo, setDecidingBo] = useState<BestOf>(savedSwiss?.decidingBestOf ?? 3);
  const [bracketBo, setBracketBo] = useState<BestOf>(savedBracket?.bestOf ?? 3);
  const [finalBo, setFinalBo] = useState<BestOf>(savedBracket?.finalBestOf ?? 3);
  const [thirdPlace, setThirdPlace] = useState(savedBracket?.thirdPlace ?? false);
  const [hasVeto, setHasVeto] = useState(tournament ? tournament.mapPool !== null : true);
  const [pool, setPool] = useState(tournament?.mapPool ?? ACTIVE_DUTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const stages: StageConfig[] = [
    ...(hasSwiss ? [{ format: 'swiss' as const, bestOf: swissBo, decidingBestOf: decidingBo }] : []),
    ...(hasBracket ? [{ format: 'single_elimination' as const, bestOf: bracketBo, finalBestOf: finalBo, thirdPlace }] : []),
  ];
  const chooseFormat = (value: string) => {
    const swiss = value !== 'bracket';
    setHasSwiss(swiss);
    setHasBracket(value !== 'swiss');
    if (swiss && maxTeams !== 8 && maxTeams !== 16) setMaxTeams(maxTeams < 8 ? 8 : 16);
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (hasVeto && pool.length !== POOL_SIZE) return setError(`Pula do veta musi mieć ${POOL_SIZE} map, a zaznaczono ${pool.length}.`);
    setBusy(true);
    setError('');
    try {
      const body: TournamentSettings = {
        name, rules, maxTeams, stages, mapPool: hasVeto ? pool : null,
        registrationEndsAt: new Date(endsAt).toISOString(),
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
  const boSelect = (label: string, value: BestOf, onChange: (value: BestOf) => void, final = false) => (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value === '3' ? 3 : 1)}>
        <option value={1}>BO1</option>
        <option value={3}>BO3</option>
        {final && <option value={5}>BO5</option>}
      </select>
    </label>
  );

  return (
    <form className="card" onSubmit={save}>
      <label>
        Nazwa turnieju
        <input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={60} required />
      </label>
      <div className="grid">
        <label>
          Format
          <select value={hasSwiss ? (hasBracket ? 'both' : 'swiss') : 'bracket'} onChange={(e) => chooseFormat(e.target.value)}>
            <option value="both">Swiss i playoffy</option>
            <option value="swiss">Tylko Swiss</option>
            <option value="bracket">Single Elimination</option>
          </select>
        </label>
        <label>
          Limit drużyn
          <select value={maxTeams} onChange={(e) => setMaxTeams(Number(e.target.value))}>
            {COUNTS.filter((count) => allowsTeamCount(stages, count)).map((count) => <option key={count}>{count}</option>)}
          </select>
        </label>
        {hasSwiss && boSelect('Mecze Swiss', swissBo, setSwissBo)}
        {hasSwiss && boSelect('Swiss: o awans i odpadnięcie', decidingBo, setDecidingBo)}
        {hasBracket && boSelect(hasSwiss ? 'Mecze playoff' : 'Mecze', bracketBo, setBracketBo)}
        {hasBracket && boSelect('Finał', finalBo, setFinalBo, true)}
        <label>
          Koniec zapisów
          <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required />
        </label>
        <label>
          Start turnieju
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required />
        </label>
      </div>
      {hasBracket && (
        <label className="check">
          <input type="checkbox" checked={thirdPlace} onChange={(e) => setThirdPlace(e.target.checked)} />
          Mecz o 3. miejsce
        </label>
      )}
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
      <button disabled={busy}>{tournament ? 'Zapisz' : 'Utwórz szkic'}</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}
