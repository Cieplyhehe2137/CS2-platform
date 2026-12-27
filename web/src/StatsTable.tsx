import { useState } from 'react';
import type { ReactNode } from 'react';
import { adr, headshotRate, rating } from '../../src/shared/stats.ts';
import type { PlayerStats } from '../../src/shared/stats.ts';
import { PlayerLink } from './PlayerLink.tsx';

const decimal = (value: number, digits: number) => value.toFixed(digits).replace('.', ',');

export const formatRating = (player: PlayerStats) => decimal(rating(player), 2);

interface Column {
  id: string;
  name: string;
  title: string;
  value: (player: PlayerStats) => number;
  format?: (value: number) => string;
  /** Na telefonie ukryta, żeby rating zmieścił się bez przewijania. */
  minor?: boolean;
}

const COLUMNS: Column[] = [
  { id: 'maps', name: 'Mapy', title: 'Rozegrane mapy', value: (player) => player.maps, minor: true },
  { id: 'kills', name: 'Z', title: 'Zabójstwa', value: (player) => player.kills },
  { id: 'deaths', name: 'Ś', title: 'Śmierci', value: (player) => player.deaths },
  { id: 'assists', name: 'A', title: 'Asysty', value: (player) => player.assists, minor: true },
  { id: 'difference', name: '+/−', title: 'Zabójstwa minus śmierci', minor: true, value: (player) => player.kills - player.deaths, format: (value) => (value > 0 ? `+${value}` : String(value).replace('-', '−')) },
  { id: 'adr', name: 'ADR', title: 'Średnie obrażenia na rundę', value: adr, format: (value) => decimal(value, 1) },
  { id: 'headshots', name: 'HS', title: 'Zabójstwa strzałem w głowę', value: headshotRate, format: (value) => `${Math.round(value * 100)}%` },
  { id: 'rating', name: 'Rating', title: 'HLTV Rating 1.0: średni gracz ma 1,00', value: rating, format: (value) => decimal(value, 2) },
];

/** Tabela graczy; klik w nagłówek sortuje. */
export function StatsTable<T extends PlayerStats>({ players, label, detail, showMaps = true, ranked = false }: {
  players: T[];
  label: string;
  /** Dopisek pod nickiem, np. drużyna. */
  detail?: (player: T) => ReactNode;
  showMaps?: boolean;
  ranked?: boolean;
}) {
  const [sort, setSort] = useState({ id: 'rating', down: true });
  const columns = COLUMNS.filter((column) => showMaps || column.id !== 'maps');
  const { value } = COLUMNS.find((column) => column.id === sort.id)!;
  const sorted = players.toSorted((a, b) => (value(b) - value(a)) * (sort.down ? 1 : -1) || rating(b) - rating(a) || a.nick.localeCompare(b.nick, 'pl'));
  return (
    <div className="table-wrap">
      <table className="stats" aria-label={label}>
        <thead>
          <tr>
            {ranked && <th className="num">#</th>}
            <th>Gracz</th>
            {columns.map(({ id, name, title, minor }) => {
              const active = sort.id === id;
              return (
                <th key={id} className={minor ? 'num minor' : 'num'} aria-sort={active ? (sort.down ? 'descending' : 'ascending') : undefined}>
                  <button type="button" title={title} aria-label={title} onClick={() => setSort({ id, down: active ? !sort.down : true })}>{name}</button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((player, index) => (
            <tr key={`${player.id}/${index}`}>
              {ranked && <td className="num muted">{index + 1}</td>}
              <td><strong><PlayerLink id={player.id} nick={player.nick} /></strong>{detail && <div className="small">{detail(player)}</div>}</td>
              {columns.map((column) => {
                const number = column.value(player);
                return <td key={column.id} className={['num', sort.id === column.id && 'digits', column.minor && 'minor'].filter(Boolean).join(' ')}>{column.format ? column.format(number) : number}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
