import { useSearchParams } from 'react-router-dom';
import { formatDay } from './format.ts';
import { allMatches, bySchedule, MatchGrid } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';

export function MatchesTab(props: PlayProps) {
  const { tournament } = props;
  const [params, setParams] = useSearchParams();
  const team = Number(params.get('druzyna')) || null;
  const teams = tournament.registrations
    .filter((entry) => entry.status === 'accepted')
    .sort((a, b) => a.team.name.localeCompare(b.team.name, 'pl'));
  const matches = allMatches(tournament)
    .filter(({ match }) => match.status !== 'bye')
    .filter(({ match }) => (team === null ? match.teamA !== null || match.teamB !== null : match.teamA === team || match.teamB === team))
    .sort(bySchedule);
  const days = Map.groupBy(matches, ({ match }) => (match.scheduledAt ? formatDay(match.scheduledAt) : 'Bez terminu'));

  return (
    <section>
      <h2>Mecze</h2>
      <label className="filter">
        Drużyna
        <select value={team ?? ''} onChange={(e) => setParams(e.target.value ? { druzyna: e.target.value } : {}, { replace: true })}>
          <option value="">Wszystkie</option>
          {teams.map((entry) => <option key={entry.id} value={entry.id}>{entry.team.name}</option>)}
        </select>
      </label>
      {matches.length === 0 && <p className="muted">Nie ma jeszcze żadnych meczów.</p>}
      {[...days].map(([day, entries]) => (
        <div key={day}><h3>{day}</h3><MatchGrid {...props} matches={entries} labels /></div>
      ))}
    </section>
  );
}
