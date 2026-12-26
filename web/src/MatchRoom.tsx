import { useState } from 'react';
import type { FormEvent } from 'react';
import type { MatchView } from '../../src/shared/play.ts';
import type { Change } from './MatchCard.tsx';

interface Props {
  match: MatchView;
  path: string;
  names: [string, string];
  busy: boolean;
  change: Change;
}

const isOpen = ({ status }: MatchView) => status === 'ready' || status === 'live';

export function MatchCall({ match: { room: { call }, mySide, canJudge }, path, names, busy, change }: Props) {
  if (!call) return null;
  return (
    <div className="notice">
      <span><strong>Sędzia wezwany przez {names[call.side === 'A' ? 0 : 1]}:</strong> <span className="rules">{call.note}</span></span>
      {(canJudge || call.side === mySide) && (
        <span><button className="quiet" disabled={busy} onClick={() => change('DELETE', `${path}/call`)}>{canJudge ? 'Załatwione' : 'Odwołaj wezwanie'}</button></span>
      )}
    </div>
  );
}

/** Gotowość, serwer i transmisja. */
export function MatchRoom({ match, path, names, busy, change }: Props) {
  const { room, mySide, canJudge, involved } = match;
  const mineReady = mySide === 'A' ? room.readyA : room.readyB;
  return (
    <>
      {match.status === 'ready' && !match.veto?.next && (involved || canJudge) && (
        <div className="ready" aria-live="polite">
          {([room.readyA, room.readyB] as const).map((ready, index) => (
            <span key={index}>{names[index]} <span className={ready ? 'chip ok' : 'chip'}>{ready ? 'Gotowi' : 'Czekamy'}</span></span>
          ))}
          {mySide && (
            <button className={mineReady ? 'quiet' : ''} disabled={busy} onClick={() => change('PUT', `${path}/ready`, { ready: !mineReady })}>
              {mineReady ? 'Jeszcze nie jesteśmy gotowi' : 'Jesteśmy gotowi'}
            </button>
          )}
        </div>
      )}
      {room.server && <Server {...room.server} />}
      {isOpen(match) && !match.report && !room.server && involved && !canJudge && <p className="muted">Adres serwera pojawi się tutaj, gdy poda go organizator albo sędzia.</p>}
      {room.streamUrl && <StreamLink url={room.streamUrl} />}
    </>
  );
}

/** Rzeczy potrzebne rzadziej: wezwanie sędziego albo ustawienia serwera. */
export function MatchTools({ match, path, busy, change }: Props) {
  if (!isOpen(match)) return null;
  if (match.canJudge) {
    return <RoomForm key={JSON.stringify([match.room.server, match.room.streamUrl])} match={match} path={path} busy={busy} change={change} />;
  }
  return match.mySide && !match.room.call ? <CallForm path={path} busy={busy} change={change} /> : null;
}

export function StreamLink({ url }: { url: string }) {
  return <p><a href={url} target="_blank" rel="noreferrer">Oglądaj transmisję</a> <span className="muted small">{new URL(url).hostname}</span></p>;
}

function Server({ address, password }: { address: string; password: string }) {
  const [copied, setCopied] = useState(false);
  const command = `connect ${address}${password && `; password ${password}`}`;
  const copy = () => navigator.clipboard.writeText(command).then(() => setCopied(true), () => setCopied(false));
  return (
    <div>
      <p className="muted small">Wklej w konsoli CS2. Nie pokazuj tego na transmisji.</p>
      <div className="map-row">
        <code className="command">{command}</code>
        <button className="quiet" onClick={copy}>{copied ? 'Skopiowane' : 'Kopiuj'}</button>
      </div>
    </div>
  );
}

function CallForm({ path, busy, change }: Pick<Props, 'path' | 'busy' | 'change'>) {
  const [note, setNote] = useState('');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (await change('POST', `${path}/call`, { note })) setNote('');
  };
  return (
    <details>
      <summary>Wezwij sędziego</summary>
      <form onSubmit={send}>
        <label>Co się dzieje? Zobaczą to sędziowie i kapitan rywali.
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={3} required />
        </label>
        <button disabled={busy}>Wezwij</button>
      </form>
    </details>
  );
}

function RoomForm({ match, path, busy, change }: Omit<Props, 'names'>) {
  const { room } = match;
  const [address, setAddress] = useState(room.server?.address ?? '');
  const [password, setPassword] = useState(room.server?.password ?? '');
  const [streamUrl, setStreamUrl] = useState(room.streamUrl ?? '');
  const save = (event: FormEvent) => {
    event.preventDefault();
    void change('PUT', `${path}/room`, { address, password, streamUrl });
  };
  return (
    <details>
      <summary>Serwer i transmisja</summary>
      <form onSubmit={save}>
        <label>Adres serwera<input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="203.0.113.7:27015" maxLength={116} autoComplete="off" /></label>
        <label>Hasło serwera, widoczne tylko dla graczy meczu i sędziów
          <input value={password} onChange={(e) => setPassword(e.target.value)} maxLength={64} autoComplete="off" />
        </label>
        <label>Link do transmisji<input type="url" value={streamUrl} onChange={(e) => setStreamUrl(e.target.value)} placeholder="https://" maxLength={200} /></label>
        <button className="quiet" disabled={busy}>Zapisz</button>
      </form>
    </details>
  );
}
