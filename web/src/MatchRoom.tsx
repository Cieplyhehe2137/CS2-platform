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

/** Organizacja meczu: transmisja, serwer, gotowość i wezwanie sędziego. */
export function MatchRoom({ match, path, names, busy, change }: Props) {
  const { room, mySide, canJudge, involved } = match;
  const open = match.status === 'ready' || match.status === 'live';
  const canGetReady = match.status === 'ready' && !match.veto?.next;
  const mineReady = mySide === 'A' ? room.readyA : room.readyB;

  return (
    <>
      {room.streamUrl && <StreamLink url={room.streamUrl} />}
      {room.server && <Server {...room.server} />}
      {open && !room.server && involved && !canJudge && <p className="muted">Adres serwera pojawi się tutaj, gdy poda go organizator albo sędzia.</p>}
      {canGetReady && (involved || canJudge) && (
        <div className="map-row" aria-live="polite">
          <span>{names[0]}: <strong>{room.readyA ? 'gotowi' : 'czekamy'}</strong></span>
          <span>{names[1]}: <strong>{room.readyB ? 'gotowi' : 'czekamy'}</strong></span>
          {mySide && (
            <button className={mineReady ? 'quiet' : ''} disabled={busy} onClick={() => change('PUT', `${path}/ready`, { ready: !mineReady })}>
              {mineReady ? 'Jeszcze nie jesteśmy gotowi' : 'Jesteśmy gotowi'}
            </button>
          )}
        </div>
      )}
      {room.call && (
        <div className="notice">
          <span><strong>Sędzia wezwany przez {names[room.call.side === 'A' ? 0 : 1]}:</strong> <span className="rules">{room.call.note}</span></span>
          {(canJudge || room.call.side === mySide) && (
            <span><button className="quiet" disabled={busy} onClick={() => change('DELETE', `${path}/call`)}>{canJudge ? 'Załatwione' : 'Odwołaj wezwanie'}</button></span>
          )}
        </div>
      )}
      {open && mySide && !room.call && !canJudge && <CallForm path={path} busy={busy} change={change} />}
      {open && canJudge && <RoomForm key={JSON.stringify([room.server, room.streamUrl])} match={match} path={path} busy={busy} change={change} />}
    </>
  );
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
