import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { isDay } from './calendar.ts';
import { formatDay } from './format.ts';
import { MatchCalendar } from './MatchCalendar.tsx';
import { allMatches, bySchedule, MatchGrid } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

const PAGE = 60;

export function MatchesTab(props: PlayProps) {
  const { tournament } = props;
  const [params, setParams] = useSearchParams();
  const team = Number(params.get('druzyna')) || null;
  const state = params.get('stan');
  const isCalendar = params.get('widok') === 'kalendarz';
  const day = params.get('dzien');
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
    .filter(({ match }) => (team === null ? match.teamA !== null || match.teamB !== null || match.scheduledAt !== null : match.teamA === team || match.teamB === team))
    .filter(({ match }) => !state || (match.status === 'finished') === (state === 'zakonczone'))
    .sort(bySchedule);
  const days = Map.groupBy(matches.slice(0, limit), ({ match }) => (match.scheduledAt ? formatDay(match.scheduledAt) : 'Bez terminu'));

  return (
    <section>
      <h2>Mecze</h2>
      <div className="views" role="group" aria-label="Widok meczów">
        <button className="quiet" aria-pressed={!isCalendar} onClick={() => filter('widok', '')}>Lista</button>
        <button className="quiet" aria-pressed={isCalendar} onClick={() => filter('widok', 'kalendarz')}>Kalendarz</button>
      </div>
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
      {isCalendar && matches.length > 0 && (
        <MatchCalendar {...props} matches={matches} day={isDay(day) ? day : null} onDay={(next) => filter('dzien', next)} />
      )}
      {!isCalendar && [...days].map(([day, entries]) => (
        <div key={day}><h3>{day}</h3><MatchGrid {...props} matches={entries} labels /></div>
      ))}
      {!isCalendar && matches.length > limit && (
        <button className="quiet more" onClick={() => setLimit(limit + PAGE)}>Pokaż kolejne mecze (zostało {matches.length - limit})</button>
      )}
    </section>
  );
}
