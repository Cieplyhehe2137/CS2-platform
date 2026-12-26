import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import type { Person } from '../../src/shared/api.ts';
import { MAX_ANNOUNCEMENT, MAX_SERVERS } from '../../src/shared/tournament.ts';
import type { Registration } from '../../src/shared/tournament.ts';
import { formatDate } from './format.ts';
import { PeopleSearch } from './PeopleSearch.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { Avatar, useSession } from './session.tsx';

/** Ogłoszenia, sędziowie i awaryjna zmiana składu; przed startem i w trakcie turnieju. */
export function OrganizerTools({ tournament, busy, change }: PlayProps) {
  const accepted = tournament.registrations.filter((entry) => entry.status === 'accepted');
  return (
    <>
      <Announcements tournament={tournament} busy={busy} change={change} />
      <Stream key={tournament.streamUrl} tournament={tournament} busy={busy} change={change} />
      <Judges tournament={tournament} busy={busy} change={change} />
      {tournament.mapPool && <Servers tournament={tournament} busy={busy} change={change} />}
      {accepted.length > 0 && tournament.status !== 'finished' && <RosterChange teams={accepted} busy={busy} change={change} />}
    </>
  );
}

function Announcements({ tournament, busy, change }: PlayProps) {
  const [text, setText] = useState('');
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (await change('POST', '/announcements', { text })) setText('');
  };
  return (
    <details>
      <summary>Ogłoszenia ({tournament.announcements.length})</summary>
      <form className="card" onSubmit={send}>
        <label>Nowe ogłoszenie, widoczne na górze strony turnieju
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={MAX_ANNOUNCEMENT} required />
        </label>
        <button disabled={busy}>Opublikuj ogłoszenie</button>
      </form>
      <ul className="list">
        {tournament.announcements.map((entry) => (
          <li key={entry.id} className="row">
            <div className="nick grow"><span className="muted small">{formatDate(entry.createdAt)}</span><div className="rules">{entry.text}</div></div>
            <button className="quiet danger" disabled={busy}
              onClick={() => window.confirm('Usunąć to ogłoszenie?') && change('DELETE', `/announcements/${entry.id}`)}>Usuń</button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function Stream({ tournament, busy, change }: PlayProps) {
  const [url, setUrl] = useState(tournament.streamUrl ?? '');
  return (
    <details>
      <summary>Transmisja turnieju{!tournament.streamUrl && ' (brak)'}</summary>
      <form className="card" onSubmit={(e) => { e.preventDefault(); void change('PUT', '/stream', { streamUrl: url }); }}>
        <label>Link widoczny na górze strony turnieju. Transmisję jednego meczu ustawisz przy meczu.
          <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://" maxLength={200} />
        </label>
        <button disabled={busy}>Zapisz link</button>
      </form>
    </details>
  );
}

function Judges({ tournament, busy, change }: PlayProps) {
  const { user } = useSession();
  return (
    <details>
      <summary>Sędziowie ({tournament.judges.length})</summary>
      <p className="muted">Sędzia wpisuje wyniki, rozstrzyga spory, cofa veto i ustala terminy meczów. Nie może sędziować meczu swojej drużyny ani zmieniać turnieju.</p>
      <ul className="list">
        {tournament.judges.map((judge) => (
          <li key={judge.id} className="row">
            <Avatar src={judge.avatar} name={judge.nick} />
            <span className="nick grow">{judge.nick}</span>
            <button className="quiet danger" disabled={busy}
              onClick={() => window.confirm(`Odebrać rolę sędziego: ${judge.nick}?`) && change('DELETE', `/judges/${judge.id}`)}>Usuń</button>
          </li>
        ))}
      </ul>
      <PeopleSearch<Person> path="/people" label="Dodaj sędziego" actions={(person, clear) => (
        tournament.judges.some((judge) => judge.id === person.id) || person.id === user?.id
          ? <span className="muted small">{person.id === user?.id ? 'To Ty' : 'Już jest sędzią'}</span>
          : <button className="quiet" disabled={busy} onClick={async () => { if (await change('PUT', `/judges/${person.id}`)) clear(); }}>Dodaj</button>
      )} />
    </details>
  );
}

function Servers({ tournament, busy, change }: PlayProps) {
  const empty = { name: '', address: '', rconPassword: '' };
  const [form, setForm] = useState(empty);
  const { servers } = tournament;
  const field = (key: keyof typeof empty) => ({
    value: form[key], required: true, autoComplete: 'off',
    onChange: (e: ChangeEvent<HTMLInputElement>) => setForm({ ...form, [key]: e.target.value }),
  });
  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (await change('POST', '/servers', form)) setForm(empty);
  };
  return (
    <details>
      <summary>Serwery CS2 ({servers.length})</summary>
      <p className="muted">Sędzia wczyta na nie mecz po vecie, zatrzyma go albo cofnie rundę, a wynik wróci na stronę sam. Serwer musi mieć plugin MatchZy.</p>
      <ul className="list">
        {servers.map((server) => (
          <li key={server.id} className="row">
            <span className="nick grow">{server.name} <span className="muted small">{server.address}</span></span>
            <button className="quiet danger" disabled={busy}
              onClick={() => window.confirm(`Usunąć serwer ${server.name}? Mecze, które na nim trwają, stracą połączenie ze stroną.`) && change('DELETE', `/servers/${server.id}`)}>Usuń</button>
          </li>
        ))}
      </ul>
      {servers.length < MAX_SERVERS && (
        <form className="card" onSubmit={add}>
          <label>Nazwa<input {...field('name')} placeholder="Serwer 1" minLength={2} maxLength={40} /></label>
          <label>Adres<input {...field('address')} placeholder="203.0.113.7:27015" maxLength={116} /></label>
          <label>Hasło zdalnej konsoli (rcon_password). Daje pełną władzę nad serwerem i nikomu go nie pokażemy.
            <input {...field('rconPassword')} type="password" autoComplete="new-password" maxLength={64} />
          </label>
          <button disabled={busy}>Sprawdź i dodaj</button>
        </form>
      )}
    </details>
  );
}

function RosterChange({ teams, busy, change }: Omit<PlayProps, 'tournament'> & { teams: Registration[] }) {
  const [teamId, setTeamId] = useState(0);
  const [leaving, setLeaving] = useState(0);
  const team = teams.find((entry) => entry.id === teamId);
  const player = team?.players.find((entry) => entry.id === leaving);
  const replace = async (person: { id: number; nick: string }) => {
    if (!window.confirm(`${team!.team.name}: ${player!.nick} schodzi, ${person.nick} wchodzi?`)) return false;
    const done = await change('PUT', `/registrations/${teamId}/players/${leaving}`, { replacementId: person.id });
    if (done) setLeaving(0);
    return done;
  };
  return (
    <details>
      <summary>Awaryjna zmiana składu</summary>
      <p className="muted">Zmienia skład tylko w tym turnieju. Drużyna na stronie zostaje bez zmian, a zmiana trafia do historii.</p>
      <div className="grid">
        <label>Drużyna
          <select value={teamId} onChange={(e) => { setTeamId(Number(e.target.value)); setLeaving(0); }}>
            <option value={0}>Wybierz</option>
            {teams.map((entry) => <option key={entry.id} value={entry.id}>{entry.team.name}</option>)}
          </select>
        </label>
        {team && (
          <label>Kto schodzi
            <select value={leaving} onChange={(e) => setLeaving(Number(e.target.value))}>
              <option value={0}>Wybierz</option>
              {team.players.map((entry) => <option key={entry.id} value={entry.id}>{entry.nick}{entry.role === 'substitute' && ' (rezerwa)'}</option>)}
            </select>
          </label>
        )}
      </div>
      {team && player && (
        <>
          {team.players.some((entry) => entry.role !== player.role) && (
            <>
              <p>Zamień rolami z kimś ze składu:</p>
              <div className="row wrap">
                {team.players.filter((entry) => entry.role !== player.role).map((entry) => (
                  <button key={entry.id} className="quiet" disabled={busy} onClick={() => replace(entry)}>{entry.nick}</button>
                ))}
              </div>
            </>
          )}
          <PeopleSearch<Person> path="/people" label="Wpuść kogoś spoza składu" actions={(person, clear) => (
            <button className="quiet" disabled={busy} onClick={async () => { if (await replace(person)) clear(); }}>Wchodzi</button>
          )} />
        </>
      )}
    </details>
  );
}
