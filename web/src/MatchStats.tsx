import { useState } from 'react';
import type { MatchView } from '../../src/shared/play.ts';
import { addLines } from '../../src/shared/stats.ts';
import type { MatchStats as Stats } from '../../src/shared/stats.ts';
import { StatsTable } from './StatsTable.tsx';
import { useStats } from './useStats.ts';

type Player = Stats['maps'][number]['players'][number];

function sum(maps: Stats['maps']): Player[] {
  const players = new Map<number, Player>();
  for (const player of maps.flatMap((map) => map.players)) {
    const before = players.get(player.id);
    players.set(player.id, before ? { ...before, ...addLines(before, player), maps: before.maps + 1 } : player);
  }
  return [...players.values()];
}

/** Statystyki graczy pobierane dopiero po rozwinięciu. */
export function MatchStats({ match, path, names }: { match: MatchView; path: string; names: [string, string] }) {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState(-1);
  const version = JSON.stringify([match.status, match.result, match.game?.maps]);
  const { stats, error } = useStats<Stats>(open ? path : null, version);
  const map = stats?.maps[chosen];
  const players = map?.players ?? sum(stats?.maps ?? []);
  return (
    <details className="match-stats" onToggle={(event) => { if (event.target === event.currentTarget) setOpen(event.currentTarget.open); }}>
      <summary>Statystyki graczy</summary>
      {open && !stats && (error ? <p className="error">{error}</p> : <p className="muted">Wczytuję…</p>)}
      {stats && stats.maps.length > 1 && (
        <div className="map-row" role="group" aria-label="Mapa">
          {['Cały mecz', ...stats.maps.map((entry) => entry.map)].map((name, index) => (
            <button key={name} type="button" className="quiet" aria-pressed={(map ? chosen : -1) === index - 1} onClick={() => setChosen(index - 1)}>{name}</button>
          ))}
        </div>
      )}
      {stats && <div className="match-tables">{(['A', 'B'] as const).map((side, index) => (
        <div key={side}>
          <h4>{names[index]}</h4>
          <StatsTable players={players.filter((player) => player.side === side)} label={`Statystyki: ${names[index]}`} showMaps={false} />
        </div>
      ))}</div>}
    </details>
  );
}
