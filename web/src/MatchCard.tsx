import { createContext, useContext, useState } from 'react';
import type { FormEvent } from 'react';
import { useParams } from 'react-router-dom';
import type { BestOf, MatchResult, Side } from '../../src/engine/match.ts';
import type { TeamSummary } from '../../src/shared/api.ts';
import { MAPS } from '../../src/shared/cs2.ts';
import type { MatchView } from '../../src/shared/play.ts';
import { formatDate, toLocalInput } from './format.ts';
import { MatchDate } from './MatchDate.tsx';
import { MatchStats } from './MatchStats.tsx';
import { MatchCall, MatchRoom, MatchTools } from './MatchRoom.tsx';
import { Pips } from './Pips.tsx';
import { ServerPanel } from './ServerPanel.tsx';
import { Avatar } from './session.tsx';
import { VetoPanel } from './VetoPanel.tsx';

/** Drużyny turnieju po id zgłoszenia, do logo przy meczach. */
export const TeamsContext = createContext<Map<number, TeamSummary>>(new Map());

const ROUNDS_TO_WIN = 13;

/** Wysyła zmianę i zwraca, czy się udała. */
export type Change = (method: string, suffix: string, body?: object) => Promise<boolean>;

export interface MatchCardProps {
  stage: number;
  match: MatchView;
  /** Podpis nad drużynami, np. nazwa rundy. */
  label?: string | undefined;
  nameOf: (team: number | null) => string;
  busy: boolean;
  change: Change;
  open?: boolean;
}

function score(result: MatchResult | null, side: Side): string {
  if (!result) return '';
  if (result.kind === 'walkover') return result.winner === side ? 'wo.' : '';
  const own = side === 'A' ? 'a' : 'b';
  const other = side === 'A' ? 'b' : 'a';
  const [only] = result.maps;
  if (result.maps.length === 1 && only) return String(only[own]);
  return String(result.maps.filter((map) => map[own] > map[other]).length);
}

function Maps({ result, names }: { result: MatchResult; names: [string, string] }) {
  if (result.kind === 'walkover') return <p>Walkower dla: {names[result.winner === 'A' ? 0 : 1]}</p>;
  return (
    <div className="maps">
      {result.maps.map((map, index) => {
        const max = Math.max(ROUNDS_TO_WIN, map.a, map.b);
        return (
          <div className="map" key={index}>
            <strong>{map.map ?? `Mapa ${index + 1}`}</strong>
            {(['a', 'b'] as const).map((side, i) => {
              const lost = map[side] < map[side === 'a' ? 'b' : 'a'] ? 'lost' : '';
              return [
                <Pips key={side} value={map[side]} max={max} className={`${side} ${lost}`} />,
                <span key={`${side}-score`} className={`digits ${lost}`} title={names[i]}>{map[side]}</span>,
              ];
            })}
          </div>
        );
      })}
    </div>
  );
}

function ResultForm({ bestOf, initial, fixedMaps, names, label, busy, onSubmit }: {
  bestOf: BestOf;
  /** Wynik, od którego zaczyna się edycja. */
  initial: MatchResult | null;
  /** Mapy z veta; bez nich wybiera się je z listy. */
  fixedMaps: string[] | null;
  names: [string, string];
  label: string;
  busy: boolean;
  onSubmit: (maps: object[]) => void;
}) {
  const [maps, setMaps] = useState(() => Array.from({ length: bestOf }, (_, index) => {
    const saved = initial?.kind === 'played' ? initial.maps[index] : undefined;
    return { map: saved?.map ?? fixedMaps?.[index] ?? '', a: String(saved?.a ?? ''), b: String(saved?.b ?? '') };
  }));
  const update = (index: number, change: Partial<(typeof maps)[number]>) =>
    setMaps(maps.map((entry, i) => (i === index ? { ...entry, ...change } : entry)));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit(maps.filter((entry) => (fixedMaps ? entry.a !== '' : entry.map)).map(({ map, a, b }) => ({ map, a: Number(a), b: Number(b) })));
  };
  return (
    <form onSubmit={submit}>
      <p className="muted small">Najpierw rundy {names[0]}, potem {names[1]}.</p>
      {maps.map((entry, index) => {
        const required = index < (bestOf + 1) / 2 || (fixedMaps ? entry.a !== '' || entry.b !== '' : entry.map !== '');
        const rounds = (side: 'a' | 'b', name: string) => (
          <input type="number" min={0} max={99} required={required} value={entry[side]}
            aria-label={`Mapa ${index + 1}, rundy: ${name}`} onChange={(e) => update(index, { [side]: e.target.value })} />
        );
        return (
          <div className="map-row" key={index}>
            {fixedMaps ? <strong className="fixed-map">{entry.map}</strong> : <select aria-label={`Mapa ${index + 1}`} required={required} value={entry.map} onChange={(e) => update(index, { map: e.target.value })}>
              <option value="">{required ? 'Wybierz mapę' : 'Nie grano'}</option>
              {MAPS.map((map) => <option key={map}>{map}</option>)}
            </select>}
            {rounds('a', names[0])} : {rounds('b', names[1])}
          </div>
        );
      })}
      <button disabled={busy}>{label}</button>
    </form>
  );
}

function ScheduleForm({ value, busy, onSave }: {
  value: string | null; busy: boolean; onSave: (scheduledAt: string | null) => void;
}) {
  const [time, setTime] = useState(value ? toLocalInput(new Date(value)) : '');
  return (
    <form className="map-row" onSubmit={(e) => { e.preventDefault(); onSave(time ? new Date(time).toISOString() : null); }}>
      <label>Termin <input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} /></label>
      <button className="quiet" disabled={busy}>Zapisz termin</button>
    </form>
  );
}

/** Drużyny, wynik i stan meczu; bez szczegółów i przycisków. */
export function MatchHead({ match, nameOf, label }: Pick<MatchCardProps, 'match' | 'nameOf' | 'label'>) {
  const { report, game } = match;
  const teams = useContext(TeamsContext);
  const playing = match.status === 'live' ? game?.maps.at(-1) : undefined;
  const status = match.status === 'bye' ? 'Wolny los'
    : match.room.call ? 'Sędzia wezwany'
    : report?.disputed ? 'Spór'
      : report ? 'Wynik czeka na potwierdzenie'
        : match.status === 'ready' && game ? 'Rozgrzewka na serwerze'
        : match.status === 'ready' && match.veto?.next && match.veto.steps.length > 0 ? 'Trwa veto'
        : match.proposal ? 'Propozycja terminu'
        : match.status === 'finished' ? (match.automatic ? 'Walkower po wycofaniu' : 'Zakończony')
          : match.status === 'live' ? ['Na żywo', playing?.map, game?.paused && 'pauza'].filter(Boolean).join(', ')
          : match.scheduledAt ? '' : match.status === 'waiting' ? 'Czeka na drużyny' : 'Termin nieustalony';
  const side = (key: Side, id: number | null) => {
    const team = id === null ? undefined : teams.get(id);
    // W trakcie meczu rundy na bieżącej mapie, po nim wynik.
    const points = playing ? String(key === 'A' ? playing.a : playing.b) : score(match.result, key);
    return (
      <span className={`side ${match.winner === null ? '' : match.winner === id ? 'winner' : 'loser'}`}>
        {team && <Avatar src={team.logoUrl} name={team.tag} size="small" />}
        <span className={id === null ? 'nick muted' : 'nick'}>{match.status === 'bye' && id === null ? 'Brak rywala' : nameOf(id)}</span>
        {points && <span className="digits">{points}</span>}
      </span>
    );
  };
  return (
    <>
      <span className="meta">
        <span>{[label, `BO${match.bestOf}`].filter(Boolean).join(', ')}</span>
        <span className={status.startsWith('Na żywo') ? 'live' : undefined}>{[match.scheduledAt && match.status !== 'finished' && match.status !== 'live' && formatDate(match.scheduledAt), status].filter(Boolean).join(', ')}</span>
      </span>
      {side('A', match.teamA)}
      {side('B', match.teamB)}
    </>
  );
}

export function MatchCard({ stage, match, label, nameOf, busy, change, open = false }: MatchCardProps) {
  const [disputing, setDisputing] = useState(false);
  const [note, setNote] = useState('');
  // Przy setkach meczów rysowanie zwiniętych formularzy kosztowałoby dziesiątki tysięcy elementów.
  const [opened, setOpened] = useState(open);
  const { slug = '' } = useParams();
  const names: [string, string] = [nameOf(match.teamA), nameOf(match.teamB)];
  const path = `/stages/${stage}/matches/${match.key}`;
  const { report, mySide, result, veto, canJudge } = match;
  const playable = match.status === 'ready' || match.status === 'live';
  const { game } = match;
  const played: MatchResult | null = game && game.maps.length > 0 ? { kind: 'played', maps: game.maps } : null;
  // Podpowiedź z serwera dopiero po meczu, bo w trakcie każda runda kasowałaby wpisywany wynik.
  const saved = report?.result ?? result ?? (game?.phase === 'ended' ? played : null);
  // Gdy organizator wpisał inne mapy niż w vecie, wraca zwykła lista.
  const fixedMaps = veto && !veto.next && (saved?.kind !== 'played' || saved.maps.every((entry, index) => entry.map === veto.maps[index]?.map))
    ? veto.maps.map((entry) => entry.map) : null;
  const formKey = JSON.stringify([saved, fixedMaps]);
  const mine = report !== null && report.side === mySide;

  const head = <MatchHead match={match} nameOf={nameOf} label={label} />;
  const myMove = veto?.next != null && match.status === 'ready' && veto.next.team === mySide;
  const { involved } = match;
  const rivalReady = mySide && match.status === 'ready' && !veto?.next && (mySide === 'A' ? match.room.readyB && !match.room.readyA : match.room.readyA && !match.room.readyB);
  const rivalProposes = match.canPropose && match.proposal !== null && match.proposal.side !== mySide;
  const className = myMove || rivalReady || rivalProposes || (canJudge && match.room.call) || (report && (canJudge ? report.disputed : !mine && !report.disputed)) ? 'match attention' : 'match';
  const hasBody = result !== null || played !== null || match.room.streamUrl !== null || (playable && involved) || (veto !== null && veto.steps.length > 0) || (playable && mySide) || match.hasStats || (canJudge && match.status !== 'bye');
  if (!hasBody) return <div className={className}>{head}</div>;

  const wide = playable && (involved || canJudge);
  const canReport = mySide && playable && !veto?.next && (!report || (mine && !report.disputed)) && !canJudge;
  const vetoPanel = veto && <VetoPanel match={match} veto={veto} path={path} names={names} canJudge={canJudge} busy={busy} change={change} />;
  const room = { match, path, names, busy, change };

  // Kolejność to pilność: wezwanie, trwające veto, potem to, co trzeba zrobić. Mapy i narzędzia stoją obok.
  return (
    <details className={wide ? `${className} wide` : className} open={open} onToggle={() => setOpened(true)}>
      <summary>{head}</summary>
      {opened && <div className="body">
        <MatchCall {...room} />
        {result && <Maps result={result} names={names} />}
        {!result && played && <Maps result={played} names={names} />}
        {match.hasStats && <MatchStats match={match} path={`/tournaments/${slug}${path}/stats`} names={names} />}
        {veto?.next && vetoPanel}
        <div className="split">
          <div className="main">
            {report && (
              <div>
                <p className="muted">Wynik zgłoszony przez {names[report.side === 'A' ? 0 : 1]}:</p>
                <Maps result={report.result} names={names} />
                {report.disputed && <p>Spór: {report.note}</p>}
              </div>
            )}
            {mySide && report?.disputed && !canJudge && <p className="muted">Wynik rozstrzygnie organizator albo sędzia.</p>}
            {mySide && report && !report.disputed && !mine && (
              <>
                <div className="map-row">
                  <button disabled={busy} onClick={() => change('POST', `${path}/confirm`, { reportId: report.id })}>Potwierdź wynik</button>
                  <button className="quiet danger" onClick={() => setDisputing(!disputing)}>Zgłoś spór</button>
                </div>
                {disputing && (
                  <form onSubmit={(e) => { e.preventDefault(); void change('POST', `${path}/dispute`, { reportId: report.id, note }); }}>
                    <label>Co się nie zgadza?<textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} required /></label>
                    <button disabled={busy}>Zgłoś spór</button>
                  </form>
                )}
              </>
            )}
            {mySide && playable && mine && !report?.disputed && <p className="muted">Czekamy na odpowiedź rywali. Możesz jeszcze poprawić wynik.</p>}
            <MatchDate {...room} />
            <MatchRoom {...room} />
            <ServerPanel match={match} path={path} busy={busy} change={change} />
            {canReport && (
              <ResultForm key={formKey} bestOf={match.bestOf} initial={saved} fixedMaps={fixedMaps} names={names} busy={busy} label={report ? 'Popraw zgłoszenie' : 'Zgłoś wynik'}
                onSubmit={(maps) => change('POST', `${path}/reports`, { maps })} />
            )}
            {canJudge && (playable || match.status === 'finished') && (
              <ResultForm key={formKey} bestOf={match.bestOf} initial={saved} fixedMaps={fixedMaps} names={names} busy={busy} label={result ? 'Zapisz korektę' : 'Zapisz wynik'}
                onSubmit={(maps) => change('PUT', `${path}/result`, { maps })} />
            )}
          </div>
          <div className="extra">
            {!veto?.next && vetoPanel}
            <MatchTools {...room} />
            {canJudge && match.status !== 'finished' && (
              <ScheduleForm key={match.scheduledAt} value={match.scheduledAt} busy={busy}
                onSave={(scheduledAt) => change('PUT', `${path}/schedule`, { scheduledAt })} />
            )}
            {canJudge && (playable || match.status === 'finished') && (
              <div className="map-row">
                {(['A', 'B'] as const).map((winner, index) => (
                  <button key={winner} className="quiet" disabled={busy}
                    onClick={() => window.confirm(`Walkower dla ${names[index]}?`) && change('PUT', `${path}/result`, { walkover: winner })}>
                    Walkower: {names[index]}
                  </button>
                ))}
                {match.status !== 'ready' && !match.automatic && (
                  <button className="quiet danger" disabled={busy}
                    onClick={() => window.confirm('Skasować wynik i zgłoszenia tego meczu?') && change('POST', `${path}/reset`)}>
                    Zresetuj mecz
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>}
    </details>
  );
}
