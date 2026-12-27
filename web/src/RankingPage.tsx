import { Link, NavLink, useSearchParams } from 'react-router-dom';
import { MIN_RANKED_MAPS, POINTS_PER_TEAM, RANKING_MONTHS, SHARES } from '../../src/shared/ranking.ts';
import type { RankingEntry } from '../../src/shared/ranking.ts';
import type { PlayerStats } from '../../src/shared/stats.ts';
import { Avatar, useSession } from './session.tsx';
import { StatsTable } from './StatsTable.tsx';
import { useStats } from './useStats.ts';
import { useTitle } from './useTitle.ts';

const LISTS = [
  { path: '/ranking', kind: 'teams', name: 'Drużyny' },
  { path: '/ranking/gracze', kind: 'players', name: 'Gracze' },
  { path: '/ranking/statystyki', kind: 'stats', name: 'Statystyki' },
] as const;
type Kind = (typeof LISTS)[number]['kind'];

const percent = (share: number) => `${Math.round(share * 100)}%`;

function Rules() {
  return (
    <details className="report">
      <summary>Skąd biorą się punkty</summary>
      <p>Zwycięzca turnieju dostaje {POINTS_PER_TEAM} punktów za każdą drużynę, która w nim grała, np. {16 * POINTS_PER_TEAM} przy 16 drużynach. Dalsze miejsca dostają część tej liczby:</p>
      <ul>
        {SHARES.slice(1).map(([upTo, share], index) => {
          const from = SHARES[index]![0] + 1;
          return <li key={upTo}>{from === upTo ? `${upTo}. miejsce` : `miejsca ${from}–${upTo}`}: {percent(share)}</li>;
        })}
      </ul>
      <p>Przy wspólnym miejscu, np. 3.–4., liczy się średnia. Bez wygranego meczu nie ma punktów.</p>
      <p>Gracz dostaje punkty swojej drużyny, jeśli był w jej głównym składzie na koniec turnieju. Zostają przy nim także po zmianie drużyny. Rezerwowi punktów nie dostają, a gracza z banem nie ma na listach, dopóki ban trwa.</p>
      <p>Liczą się zakończone turnieje. Administrator strony może wyłączyć turniej z rankingu, np. testowy.</p>
    </details>
  );
}

function PointsTable({ entries, kind }: { entries: RankingEntry[]; kind: 'teams' | 'players' }) {
  const { user } = useSession();
  const isMine = (id: number) => (kind === 'players' ? id === user?.id : user?.teams.some((team) => team.id === id));
  return (
    <div className="table-wrap">
      <table className="ranking" aria-label={kind === 'teams' ? 'Ranking drużyn' : 'Ranking graczy'}>
        <thead>
          <tr>
            <th className="num">#</th><th>{kind === 'teams' ? 'Drużyna' : 'Gracz'}</th>
            <th className="num minor">Turnieje</th><th className="num minor">Wygrane turnieje</th><th className="num minor">Mecze</th><th className="num">Punkty</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => (
            <tr key={entry.id} className={isMine(entry.id) ? 'mine' : undefined}>
              <td className="num digits">{entry.position}</td>
              <td>
                <Link to={`/${kind === 'teams' ? 'druzyny' : 'gracze'}/${entry.id}`} className="row">
                  <Avatar src={entry.image} name={entry.short} size="small" /><strong className="nick">{entry.name}</strong>
                </Link>
              </td>
              <td className="num minor">{entry.tournaments}</td>
              <td className="num minor">{entry.titles}</td>
              <td className="num minor">{entry.won}–{entry.lost}</td>
              <td className="num digits"><strong>{entry.points}</strong></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RankingPage({ kind }: { kind: Kind }) {
  const [params, setParams] = useSearchParams();
  const all = params.get('okres') === 'wszystko';
  const { stats: entries, error } = useStats<RankingEntry[] | PlayerStats[]>(`/rankings/${kind}?period=${all ? 'all' : 'year'}`);
  useTitle('Ranking');
  return (
    <>
      <p className="kicker">CS2</p>
      <h1>Ranking</h1>
      <nav className="tabs" aria-label="Rankingi" style={{ marginTop: 20 }}>
        {LISTS.map(({ path, name }) => <NavLink key={path} to={{ pathname: path, search: params.toString() }} end>{name}</NavLink>)}
      </nav>
      <section>
        <div className="row wrap" role="group" aria-label="Okres">
          <button className={all ? 'quiet' : undefined} aria-pressed={!all} onClick={() => setParams({})}>Ostatnie {RANKING_MONTHS} miesięcy</button>
          <button className={all ? undefined : 'quiet'} aria-pressed={all} onClick={() => setParams({ okres: 'wszystko' })}>Cały czas</button>
        </div>
        <div style={{ marginTop: 20 }}>
          {!entries ? (error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>)
            : entries.length === 0 ? <p className="muted">{kind === 'stats' ? `Nikt nie rozegrał jeszcze ${MIN_RANKED_MAPS} map na serwerze CS2 w zakończonych turniejach.` : 'Ranking ruszy po pierwszym zakończonym turnieju.'}</p>
              : kind === 'stats' ? <StatsTable players={entries as PlayerStats[]} label="Ranking statystyk" ranked />
                : <PointsTable entries={entries as RankingEntry[]} kind={kind} />}
        </div>
        {kind === 'stats'
          ? <p className="muted small">Co najmniej {MIN_RANKED_MAPS} mapy na serwerze CS2 w zakończonych turniejach. Rating to publiczny wzór HLTV 1.0, w którym średni gracz ma 1,00.</p>
          : <Rules />}
      </section>
    </>
  );
}
