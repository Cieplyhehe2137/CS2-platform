import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatDay } from './format.ts';
import { allMatches, bySchedule, MatchGrid } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

const PAGE = 60;

export function MatchesTab(props: PlayProps) {
  const { tournament } = props;
  const [params, setParams] = useSearchParams();
  const team = Number(params.get('druzyna')) || null;
  const state = params.get('stan');
  const [limit, setLimit] = useState(PAGE);
  const filter = (name: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
    setLimit(PAGE);
  };
  const teams = tournament.registrations
    .filter((entry) => entry.status === 'accepted')
    .sort((a, b) => a.team.name.localeCompare(b.team.name, 'pl'));
  const matches = allMatches(tournament)
    .filter(({ match }) => match.status !== 'bye')
    .filter(({ match }) => (team === null ? match.teamA !== null || match.teamB !== null : match.teamA === team || match.teamB === team))
    .filter(({ match }) => !state || (match.status === 'finished') === (state === 'zakonczone'))
    .sort(bySchedule);
  const days = Map.groupBy(matches.slice(0, limit), ({ match }) => (match.scheduledAt ? formatDay(match.scheduledAt) : 'Bez terminu'));

  return (
    <section>
      <h2>Mecze</h2>
      <div className="filters">
      <label className="filter">
        Drużyna
        <select value={team ?? ''} onChange={(e) => filter('druzyna', e.target.value)}>
          <option value="">Wszystkie</option>
          {teams.map((entry) => <option key={entry.id} value={entry.id}>{entry.team.name}</option>)}
        </select>
      </label>
      <label className="filter">
        Stan
        <select value={state ?? ''} onChange={(e) => filter('stan', e.target.value)}>
          <option value="">Wszystkie</option>
          <option value="do-rozegrania">Do rozegrania</option>
          <option value="zakonczone">Zakończone</option>
        </select>
      </label>
      </div>
      {matches.length === 0 && <p className="muted">{team || state ? 'Żaden mecz nie pasuje do filtrów.' : 'Nie ma jeszcze żadnych meczów.'}</p>}
      {[...days].map(([day, entries]) => (
        <div key={day}><h3>{day}</h3><MatchGrid {...props} matches={entries} labels /></div>
      ))}
      {matches.length > limit && (
        <button className="quiet more" onClick={() => setLimit(limit + PAGE)}>Pokaż kolejne mecze (zostało {matches.length - limit})</button>
      )}
    </section>
  );
}
