import { useState } from 'react';
import type { FormEvent } from 'react';
import type { BestOf } from '../../src/engine/match.ts';
import { ACTIVE_DUTY, MAPS } from '../../src/shared/cs2.ts';
import { allowedTeamCounts, isBracketConfig } from '../../src/shared/tournament.ts';
import type { StageConfig, Tournament, TournamentSettings } from '../../src/shared/tournament.ts';
import { POOL_SIZE } from '../../src/shared/veto.ts';
import { api, messageOf } from './api.ts';
import { toLocalInput } from './format.ts';

const DAY = 86_400_000;
type Format = 'swiss' | 'groups' | 'bracket';
type Elimination = 'single' | 'double';
const GROUPS = Array.from({ length: 16 }, (_, index) => index + 1);
const ADVANCE = [1, 2, 3, 4, 5, 6, 7, 8];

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
  const savedGroups = tournament?.stages.find((stage) => stage.format === 'groups');
  const savedBracket = tournament?.stages.find(isBracketConfig);
  const [name, setName] = useState(tournament?.name ?? '');
  const [rules, setRules] = useState(tournament?.rules ?? '');
  const [maxTeams, setMaxTeams] = useState(tournament?.maxTeams ?? 16);
  const [endsAt, setEndsAt] = useState(tournament ? toLocalInput(new Date(tournament.registrationEndsAt)) : eveningIn(7));
  const [startsAt, setStartsAt] = useState(tournament ? toLocalInput(new Date(tournament.startsAt)) : eveningIn(8));
  const [first, setFirst] = useState<Format>(savedGroups ? 'groups' : tournament && !savedSwiss ? 'bracket' : 'swiss');
  const [hasPlayoffs, setHasPlayoffs] = useState(tournament ? !!savedBracket : true);
  const [elimination, setElimination] = useState<Elimination>(savedBracket?.format === 'double_elimination' ? 'double' : 'single');
  const [groups, setGroups] = useState(savedGroups?.groups ?? 4);
  const [advance, setAdvance] = useState(tournament && !savedBracket ? 2 : savedGroups?.advance ?? 2);
  const [groupBo, setGroupBo] = useState<BestOf>(savedGroups?.bestOf ?? 1);
  const [swissBo, setSwissBo] = useState<BestOf>(savedSwiss?.bestOf ?? 1);
  const [decidingBo, setDecidingBo] = useState<BestOf>(savedSwiss?.decidingBestOf ?? 3);
  const [bracketBo, setBracketBo] = useState<BestOf>(savedBracket?.bestOf ?? 3);
  const [finalBo, setFinalBo] = useState<BestOf>(savedBracket?.finalBestOf ?? 3);
  const [thirdPlace, setThirdPlace] = useState(savedBracket?.format === 'single_elimination' && savedBracket.thirdPlace);
  const [hasVeto, setHasVeto] = useState(tournament ? tournament.mapPool !== null : true);
  const [pool, setPool] = useState(tournament?.mapPool ?? ACTIVE_DUTY);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const hasBracket = first === 'bracket' || hasPlayoffs;
  const bracket: StageConfig = elimination === 'double'
    ? { format: 'double_elimination', bestOf: bracketBo, finalBestOf: finalBo }
    : { format: 'single_elimination', bestOf: bracketBo, finalBestOf: finalBo, thirdPlace };
  const groupStage = (count: number, advancing: number): StageConfig[] => [
    { format: 'groups', bestOf: groupBo, groups: count, advance: hasPlayoffs ? advancing : 1 }, ...(hasPlayoffs ? [bracket] : []),
  ];
  const advanceOptions = (count: number) => ADVANCE.filter((value) => allowedTeamCounts(groupStage(count, value)).length > 0);
  // Zmiana liczby grup może wykluczyć wybraną liczbę awansujących.
  const advancing = advanceOptions(groups).includes(advance) ? advance : advanceOptions(groups)[0]!;
  const stages: StageConfig[] = first === 'groups' ? groupStage(groups, advancing) : [
    ...(first === 'swiss' ? [{ format: 'swiss' as const, bestOf: swissBo, decidingBestOf: decidingBo }] : []),
    ...(hasBracket ? [bracket] : []),
  ];
  const counts = allowedTeamCounts(stages);
  const limit = counts.find((count) => count >= maxTeams) ?? counts.at(-1)!;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (hasVeto && pool.length !== POOL_SIZE) return setError(`Pula do veta musi mieć ${POOL_SIZE} map, a zaznaczono ${pool.length}.`);
    setBusy(true);
    setError('');
    try {
      const body: TournamentSettings = {
        name, rules, maxTeams: limit, stages, mapPool: hasVeto ? pool : null,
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
          <select value={first === 'bracket' ? elimination : first} onChange={(e) => {
            const value = e.target.value as Exclude<Format, 'bracket'> | Elimination;
            const isElimination = value === 'single' || value === 'double';
            setFirst(isElimination ? 'bracket' : value);
            if (isElimination) setElimination(value);
          }}>
            <option value="swiss">Swiss</option>
            <option value="groups">Grupy, każdy z każdym</option>
            <option value="single">Single Elimination</option>
            <option value="double">Double Elimination</option>
          </select>
        </label>
        {first !== 'bracket' && (
          <label>
            Po pierwszej fazie
            <select value={hasPlayoffs ? elimination : 'end'} onChange={(e) => {
              const value = e.target.value as Elimination | 'end';
              setHasPlayoffs(value !== 'end');
              if (value !== 'end') setElimination(value);
            }}>
              <option value="single">Playoffy, Single Elimination</option>
              <option value="double">Playoffy, Double Elimination</option>
              <option value="end">Koniec turnieju</option>
            </select>
          </label>
        )}
        {first === 'groups' && (
          <label>
            Liczba grup
            <select value={groups} onChange={(e) => setGroups(Number(e.target.value))}>
              {GROUPS.map((count) => <option key={count} value={count}>{count === 1 ? '1 (wspólna tabela)' : count}</option>)}
            </select>
          </label>
        )}
        {first === 'groups' && hasPlayoffs && (
          <label>
            {groups === 1 ? 'Awansuje drużyn' : 'Awans z każdej grupy'}
            <select value={advancing} onChange={(e) => setAdvance(Number(e.target.value))}>
              {advanceOptions(groups).map((count) => <option key={count}>{count}</option>)}
            </select>
          </label>
        )}
        <label>
          Limit drużyn
          <select value={limit} onChange={(e) => setMaxTeams(Number(e.target.value))}>
            {counts.map((count) => <option key={count}>{count}</option>)}
          </select>
        </label>
        {first === 'groups' && boSelect('Mecze w grupach', groupBo, setGroupBo)}
        {first === 'swiss' && boSelect('Mecze Swiss', swissBo, setSwissBo)}
        {first === 'swiss' && boSelect('Swiss: o awans i odpadnięcie', decidingBo, setDecidingBo)}
        {hasBracket && boSelect(first === 'bracket' ? 'Mecze' : 'Mecze playoff', bracketBo, setBracketBo)}
        {hasBracket && boSelect(elimination === 'double' ? 'Wielki finał' : 'Finał', finalBo, setFinalBo, true)}
        <label>
          Koniec zapisów
          <input type="datetime-local" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} required />
        </label>
        <label>
          Start turnieju
          <input type="datetime-local" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} required />
        </label>
      </div>
      {hasBracket && elimination === 'single' && (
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
