import { Link } from 'react-router-dom';
import type { Place } from '../../src/engine/placement.ts';
import type { PastMatch, PastTournament, PlayerProfile } from '../../src/shared/ranking.ts';
import { formatShortDay } from './format.ts';
import { Avatar } from './session.tsx';

export const formatPlace = ({ from, to }: Place) => (from === to ? `${from}.` : `${from}.–${to}.`);

/** Najważniejsze liczby z profilu drużyny albo gracza. */
export function CareerTiles({ profile: { ranking, record } }: { profile: Pick<PlayerProfile, 'ranking' | 'record'> }) {
  const matches = record.won + record.lost;
  const tiles = [
    { name: 'Ranking', value: ranking ? `${ranking.position}.` : '–', note: ranking ? `Punkty: ${ranking.points}` : 'Jeszcze bez punktów' },
    { name: 'Turnieje', value: record.tournaments, note: `Wygrane: ${record.titles}` },
    { name: 'Mecze', value: `${record.won}–${record.lost}`, note: 'Wygrane i przegrane' },
    { name: 'Skuteczność', value: matches > 0 ? `${Math.round(record.won / matches * 100)}%` : '–', note: 'Wygranych meczów' },
  ];
  return (
    <ul className="map-tiles career">
      {tiles.map(({ name, value, note }) => <li key={name} className="tile"><span>{name}</span><strong className="digits">{value}</strong><span>{note}</span></li>)}
    </ul>
  );
}

function outcomeOf({ status, place, teams }: PastTournament): string {
  if (place) return `${formatPlace(place)} z ${teams}`;
  return status === 'published' ? 'Przed startem' : 'W trakcie';
}

export function TournamentHistory({ history, showTeam = false }: { history: PastTournament[]; showTeam?: boolean }) {
  if (history.length === 0) return <p className="muted">Nie ma tu jeszcze żadnego turnieju.</p>;
  return (
    <div className="table-wrap">
      <table className="history" aria-label="Turnieje">
        <thead><tr><th>Turniej</th><th className="num">Miejsce</th><th className="num">Bilans</th><th className="num">Punkty</th></tr></thead>
        <tbody>
          {history.map((entry) => (
            <tr key={entry.slug}>
              <td>
                <Link to={`/turnieje/${entry.slug}`}><strong>{entry.name}</strong></Link>
                <div className="muted small">
                  {formatShortDay(entry.startsAt)}
                  {showTeam && <> · <Link to={`/druzyny/${entry.team.id}`}>{entry.team.name}</Link></>}
                  {entry.role === 'substitute' && ' · rezerwa'}
                  {!entry.ranked && ' · poza rankingiem'}
                </div>
              </td>
              <td className="num">{outcomeOf(entry)}</td>
              <td className="num">{entry.teams === null ? '–' : `${entry.won}–${entry.lost}`}</td>
              <td className="num">{entry.points > 0 ? <strong>{entry.points}</strong> : '–'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RecentMatches({ matches }: { matches: PastMatch[] }) {
  return (
    <ul className="list recent">
      {matches.map(({ tournament, opponent, won, score }, index) => (
        <li key={index} className="row">
          <span className={won ? 'badge published' : 'badge finished'} aria-label={won ? 'Wygrana' : 'Przegrana'}>{won ? 'W' : 'P'}</span>
          <Avatar src={opponent?.logoUrl ?? null} name={opponent?.tag ?? '?'} size="small" />
          <div className="nick grow">
            {opponent ? <Link to={`/druzyny/${opponent.id}`}><strong>{opponent.name}</strong></Link> : 'Nieznana drużyna'}
            <div className="small"><Link className="muted" to={`/turnieje/${tournament.slug}/mecze`}>{tournament.name}</Link></div>
          </div>
          <strong className="digits">{score ? score.join(':') : 'Walkower'}</strong>
        </li>
      ))}
    </ul>
  );
}

export function MapRecord({ maps }: { maps: PlayerProfile['maps'] }) {
  return (
    <ul className="map-tiles">
      {maps.map(({ map, won, lost }) => (
        <li key={map} className="tile"><strong>{map}</strong><span>Wygrane {won}, przegrane {lost}</span></li>
      ))}
    </ul>
  );
}
