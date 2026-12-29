import { createContext, useContext, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { MAX_SAY } from '../../src/shared/play.ts';
import type { MatchView, ServerAction } from '../../src/shared/play.ts';
import type { Tournament } from '../../src/shared/tournament.ts';
import type { Change } from './MatchCard.tsx';

/** Serwery turnieju; puste dla wszystkich poza organizatorem i sędziami. */
export const ServersContext = createContext<Tournament['servers']>([]);

/** Wczytanie meczu na serwer CS2 i polecenia sędziego. */
export function ServerPanel({ match, path, busy, change }: { match: MatchView; path: string; busy: boolean; change: Change }) {
  const servers = useContext(ServersContext);
  const { game, veto } = match;
  if (!match.canJudge || (match.status !== 'ready' && match.status !== 'live')) return null;
  if (!game) {
    return servers.length > 0 && veto && !veto.next ? <LoadForm servers={servers} path={path} busy={busy} change={change} /> : null;
  }
  const send = (action: ServerAction, body: object = {}) => change('POST', `${path}/server/command`, { action, ...body });
  const end = (question: string) => window.confirm(question) && void send('end');
  if (game.phase === 'ended') {
    return (
      <div className="server">
        <p>Serwer skończył ten mecz, ale strona nie ma pewnego wyniku. Sprawdź go i wpisz niżej.</p>
        <button className="quiet" disabled={busy} onClick={() => end('Odpiąć mecz od serwera?')}>Odepnij serwer</button>
      </div>
    );
  }
  return (
    <div className="server">
      <strong>Serwer CS2: {game.phase === 'loaded' ? 'trwa rozgrzewka' : game.paused ? 'pauza' : 'mecz trwa'}</strong>
      <div className="map-row">
        {game.phase === 'loaded' && (
          <button disabled={busy} onClick={() => window.confirm('Zacząć mecz, nawet jeśli nie wszyscy są gotowi?') && void send('start')}>Wymuś start</button>
        )}
        {game.phase === 'live' && (game.paused
          ? <button disabled={busy} onClick={() => void send('unpause')}>Wznów mecz</button>
          : <button disabled={busy} onClick={() => void send('pause')}>Zatrzymaj mecz</button>)}
        <button className="quiet danger" disabled={busy}
          onClick={() => end('Przerwać mecz na serwerze? Wynik na serwerze przepadnie.')}>Zakończ na serwerze</button>
      </div>
      {game.restorable.length > 0 && <Restore options={game.restorable} busy={busy} onRestore={(round) => send('restore', { round })} />}
      <Say busy={busy} onSay={(text) => send('say', { text })} />
      <Link to="/komendy" target="_blank" className="small">Komendy na serwerze</Link>
    </div>
  );
}

function LoadForm({ servers, path, busy, change }: { servers: Tournament['servers']; path: string; busy: boolean; change: Change }) {
  const [serverId, setServerId] = useState(servers[0]!.id);
  const [loading, setLoading] = useState(false);
  const load = async (event: FormEvent) => {
    event.preventDefault();
    setLoading(true);
    // Po udanym wczytaniu ten formularz znika.
    if (!await change('POST', `${path}/server`, { serverId })) setLoading(false);
  };
  return (
    <form className="server" onSubmit={load}>
      <label>Serwer CS2
        <select value={serverId} onChange={(e) => setServerId(Number(e.target.value))}>
          {servers.map((server) => <option key={server.id} value={server.id}>{server.name} ({server.address})</option>)}
        </select>
      </label>
      <button disabled={busy}>{loading ? 'Wczytuję…' : 'Wczytaj mecz na serwer'}</button>
      <p className="muted small">Serwer dostanie mapy z veta i oba składy, a gracze zobaczą adres i nowe hasło.</p>
    </form>
  );
}

function Restore({ options, busy, onRestore }: {
  options: { round: number; a: number; b: number }[]; busy: boolean; onRestore: (round: number) => Promise<boolean>;
}) {
  const [chosen, setChosen] = useState('');
  const option = options.find(({ round }) => String(round) === chosen);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (option && window.confirm(`Cofnąć mapę do stanu ${option.a}:${option.b}? Mecz stanie na pauzie.`) && await onRestore(option.round)) setChosen('');
  };
  return (
    <form className="map-row" onSubmit={submit}>
      <label>Cofnij mapę
        <select value={option ? chosen : ''} onChange={(e) => setChosen(e.target.value)} required>
          <option value="">Wybierz stan</option>
          {options.toReversed().map(({ round, a, b }) => (
            <option key={round} value={round}>{round === 0 ? 'Początek mapy' : `Po rundzie ${round}, ${a}:${b}`}</option>
          ))}
        </select>
      </label>
      <button className="quiet" disabled={busy}>Cofnij</button>
    </form>
  );
}

function Say({ busy, onSay }: { busy: boolean; onSay: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await onSay(text)) setText('');
  };
  return (
    <form className="map-row" onSubmit={submit}>
      <label>Wiadomość na czat gry
        <input value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_SAY} required autoComplete="off" />
      </label>
      <button className="quiet" disabled={busy}>Wyślij</button>
    </form>
  );
}
