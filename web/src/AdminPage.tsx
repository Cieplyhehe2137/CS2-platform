import { useCallback, useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import type { Account } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { formatDate } from './format.ts';
import { ModerationCases } from './ModerationCases.tsx';
import { PeopleSearch, PersonName } from './PeopleSearch.tsx';
import { Avatar, useSession } from './session.tsx';
import { useTitle } from './useTitle.ts';

const DAY = 86_400_000;
const LENGTHS = [['7', 'Tydzień'], ['30', '30 dni'], ['90', '90 dni'], ['365', 'Rok'], ['', 'Bezterminowo']] as const;

export function AdminPage() {
  const { user, refresh } = useSession();
  useTitle('Administracja');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [banning, setBanning] = useState<Pick<Account, 'steamId' | 'nick'> | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isAdmin = user?.isAdmin === true;

  const load = useCallback(() => api<Account[]>('GET', '/admin/accounts').then(setAccounts, (cause) => setError(messageOf(cause))), []);
  useEffect(() => { if (isAdmin) void load(); }, [isAdmin, load]);
  if (!isAdmin) return <><h1>Administracja</h1><p>Ta strona jest tylko dla administratora.</p></>;

  const send = async (method: string, path: string, body?: object) => {
    setBusy(true);
    setError('');
    try {
      await api(method, path, body);
      setBanning(null);
      await load();
      // Nadanie roli zamyka też wniosek, więc zmienia się licznik w menu.
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
      window.scrollTo({ top: 0 });
    } finally {
      setBusy(false);
    }
  };
  const setOrganizer = (account: Account, value: boolean) => send('PUT', `/admin/accounts/${account.id}/organizer`, { value });
  const ban = (account: Account) => {
    setBanning(account);
    // Formularz jest nad listami.
    window.scrollTo({ top: 0 });
  };
  const organizers = accounts.filter((account) => account.isOrganizer);
  const banned = accounts.filter((account) => account.ban);
  const row = (account: Account, actions: ReactNode) => (
    <li key={account.steamId} className="row">
      <Avatar src={account.avatar} name={account.nick || '?'} />
      <PersonName person={account} />
      <span className="actions">{actions}</span>
    </li>
  );

  return (
    <>
      <h1>Administracja</h1>
      {error && <p className="error" role="alert">{error}</p>}
      {banning && <BanForm key={banning.steamId} target={banning} busy={busy} onCancel={() => setBanning(null)}
        onSave={(body) => send('PUT', `/admin/bans/${banning.steamId}`, body)} />}
      <ModerationCases onChange={load} revision={accounts} />
      <section>
        <h2>Gracze</h2>
        <PeopleSearch<Account> path="/admin/accounts" label="Znajdź gracza, żeby nadać mu rolę albo bana" actions={(found, clear) => {
          if (found.isAdmin) return <span className="muted small">Administrator</span>;
          return (
            <>
              <button className="quiet" disabled={busy || found.isOrganizer} onClick={() => { clear(); void setOrganizer(found, true); }}>
                {found.isOrganizer ? 'Jest organizatorem' : 'Zrób organizatorem'}
              </button>
              <button className="quiet danger" onClick={() => { clear(); ban(found); }}>{found.ban ? 'Zmień bana' : 'Zbanuj'}</button>
            </>
          );
        }} />
      </section>
      <section>
        <h2>Organizatorzy</h2>
        <p className="muted">Mogą zakładać turnieje. Po odebraniu roli nadal prowadzą te, które już założyli.</p>
        <ul className="list">
          {organizers.map((account) => row(account, account.isAdmin
            ? <span className="muted small">Administrator</span>
            : (
              <button className="quiet danger" disabled={busy}
                onClick={() => window.confirm(`Odebrać rolę organizatora: ${account.nick}?`) && setOrganizer(account, false)}>
                Odbierz rolę
              </button>
            )))}
        </ul>
      </section>
      <section>
        <h2>Bany</h2>
        <p className="muted">Drużyna ze zbanowanym graczem w składzie nie zgłosi się do turnieju ani nie wystartuje. Zbanowany nie zmieni też nazwy ani logo drużyny i nie założy turnieju. Trwających turniejów ban nie przerywa.</p>
        {banned.length === 0 && <p>Nikt nie ma teraz bana.</p>}
        <ul className="list">
          {banned.map((account) => row(account, (
            <>
              <span className="small">{account.ban!.reason} · {account.ban!.expiresAt ? `do ${formatDate(account.ban!.expiresAt)}` : 'bezterminowo'}</span>
              <button className="quiet" disabled={busy} onClick={() => ban(account)}>Zmień</button>
              <button className="quiet" disabled={busy}
                onClick={() => window.confirm(`Zdjąć bana: ${account.nick || account.steamId}?`) && send('DELETE', `/admin/bans/${account.steamId}`)}>
                Zdejmij
              </button>
            </>
          )))}
        </ul>
        <OtherBan onPick={(steamId) => { setBanning({ steamId, nick: '' }); window.scrollTo({ top: 0 }); }} />
      </section>
    </>
  );
}

function BanForm({ target, busy, onSave, onCancel }: {
  target: Pick<Account, 'steamId' | 'nick'>;
  busy: boolean;
  onSave: (body: { reason: string; expiresAt: string | null }) => void;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('30');
  const save = (event: FormEvent) => {
    event.preventDefault();
    onSave({ reason, expiresAt: days ? new Date(Date.now() + Number(days) * DAY).toISOString() : null });
  };
  return (
    <form className="card" onSubmit={save}>
      <strong>Ban: {target.nick || target.steamId}</strong>
      <label>Powód (zobaczy go zbanowany)
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required autoFocus />
      </label>
      <label>Na jak długo
        <select value={days} onChange={(e) => setDays(e.target.value)}>
          {LENGTHS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select>
      </label>
      <div className="row">
        <button disabled={busy}>Zbanuj</button>
        <button type="button" className="quiet" onClick={onCancel}>Anuluj</button>
      </div>
    </form>
  );
}

function OtherBan({ onPick }: { onPick: (steamId: string) => void }) {
  const [steamId, setSteamId] = useState('');
  return (
    <details>
      <summary>Zbanuj kogoś, kto nie ma jeszcze konta</summary>
      <form className="card" onSubmit={(e) => { e.preventDefault(); onPick(steamId); setSteamId(''); }}>
        <label>SteamID64<input value={steamId} onChange={(e) => setSteamId(e.target.value.trim())} pattern="\d{17}" title="17 cyfr" inputMode="numeric" required /></label>
        <button className="quiet">Dalej</button>
      </form>
    </details>
  );
}
