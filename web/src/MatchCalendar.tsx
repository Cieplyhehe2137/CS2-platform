import { useContext, useState } from 'react';
import { dayOf, monthGrid, monthOf, shiftMonth, startingDay } from './calendar.ts';
import { formatDay, formatMonth, formatTime } from './format.ts';
import { TeamsContext } from './MatchCard.tsx';
import { MatchGrid } from './play-helpers.tsx';
import type { PlayProps, StageMatch } from './play-helpers.tsx';

const WEEKDAYS = ['pon.', 'wt.', 'śr.', 'czw.', 'pt.', 'sob.', 'niedz.'];
/** Tyle meczów mieści się w polu dnia; pozostałe są pod kalendarzem. */
const IN_CELL = 3;
const PAGE = 60;

/** Miesiąc z meczami, a pod nim mecze wybranego dnia. */
export function MatchCalendar({ matches, day, onDay, ...props }: PlayProps & {
  /** Po filtrach, od najwcześniejszego. */
  matches: StageMatch[];
  /** Dzień z adresu strony. */
  day: string | null;
  onDay: (day: string) => void;
}) {
  const days = Map.groupBy(matches.filter(({ match }) => match.scheduledAt), ({ match }) => dayOf(new Date(match.scheduledAt!)));
  const undated = matches.filter(({ match }) => !match.scheduledAt && match.status !== 'finished');
  const today = dayOf(new Date());
  // Zapamiętany, żeby zmiana terminu nie przeniosła widoku w trakcie pracy.
  const [initial] = useState(() => startingDay([...days.keys()], today));
  const selected = day ?? initial ?? startingDay([...days.keys()], today);
  const [browsed, setBrowsed] = useState<string | null>(null);
  const month = browsed ?? monthOf(selected ?? today);
  const months = [...days.keys(), today, selected ?? today].map(monthOf).sort();
  const chosen = selected ? days.get(selected) ?? [] : [];

  return (
    <>
      <div className="month">
        <div className="month-head">
          <button className="quiet" disabled={month <= months[0]!} aria-label="Poprzedni miesiąc" onClick={() => setBrowsed(shiftMonth(month, -1))}>‹</button>
          <h3 aria-live="polite">{formatMonth(month)}</h3>
          <button className="quiet" disabled={month >= months.at(-1)!} aria-label="Następny miesiąc" onClick={() => setBrowsed(shiftMonth(month, 1))}>›</button>
        </div>
        <div className="month-days">
          {WEEKDAYS.map((name) => <span key={name} className="weekday" aria-hidden="true">{name}</span>)}
          {monthGrid(month).map((key, index) => (key === null ? <span key={index} />
            : <Day key={key} day={key} isToday={key === today} isSelected={key === selected} matches={days.get(key) ?? []}
                onSelect={() => { setBrowsed(null); onDay(key); }} />))}
        </div>
      </div>
      {days.size === 0 && <p className="muted">Żaden mecz nie ma jeszcze terminu.</p>}
      {selected && days.size > 0 && (
        <div>
          <h3>{formatDay(`${selected}T12:00:00`)}</h3>
          {chosen.length === 0 && <p className="muted">Tego dnia nie ma meczów.</p>}
          <Pages key={selected} {...props} matches={chosen} />
        </div>
      )}
      {undated.length > 0 && (
        <details className="undated">
          <summary>Bez terminu ({undated.length})</summary>
          <Pages {...props} matches={undated} />
        </details>
      )}
    </>
  );
}

function Day({ day, matches, isToday, isSelected, onSelect }: {
  day: string; matches: StageMatch[]; isToday: boolean; isSelected: boolean; onSelect: () => void;
}) {
  const teams = useContext(TeamsContext);
  const tag = (team: number | null) => (team === null ? '?' : teams.get(team)?.tag ?? '?');
  const number = <span className="date" aria-current={isToday ? 'date' : undefined}>{Number(day.slice(8))}</span>;
  if (matches.length === 0) return <div className={isSelected ? 'day selected' : 'day'}>{number}</div>;
  const isLive = matches.some(({ match }) => match.status === 'live');
  const isMine = matches.some(({ match }) => match.involved);
  return (
    <button type="button" className={`day busy ${isSelected ? 'selected' : ''} ${isMine ? 'mine' : ''}`} aria-pressed={isSelected} onClick={onSelect}
      aria-label={[formatDay(`${day}T12:00:00`), `mecze: ${matches.length}`, isMine && 'w tym Twój', isLive && 'na żywo'].filter(Boolean).join(', ')}>
      {number}
      <span className={isLive ? 'amount live' : 'amount'}>{matches.length}</span>
      {matches.slice(0, IN_CELL).map(({ stage, match }) => (
        <span key={`${stage.position}/${match.key}`} className={`entry ${match.status} ${match.involved ? 'mine' : ''}`}>
          <span>{formatTime(match.scheduledAt!)}</span> {match.teamA === null && match.teamB === null ? 'Do ustalenia' : `${tag(match.teamA)} - ${tag(match.teamB)}`}
        </span>
      ))}
      {matches.length > IN_CELL && <span className="entry more-entries">+{matches.length - IN_CELL}</span>}
    </button>
  );
}

function Pages({ matches, ...props }: PlayProps & { matches: StageMatch[] }) {
  const [limit, setLimit] = useState(PAGE);
  return (
    <>
      <MatchGrid {...props} matches={matches.slice(0, limit)} labels />
      {matches.length > limit && (
        <button className="quiet more" onClick={() => setLimit(limit + PAGE)}>Pokaż kolejne mecze (zostało {matches.length - limit})</button>
      )}
    </>
  );
}
