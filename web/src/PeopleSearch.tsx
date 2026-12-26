import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api, messageOf } from './api.ts';
import { Avatar } from './session.tsx';

/** Szuka kont po nicku, SteamID albo adresie profilu i rysuje przy każdym przyciski z `actions`. */
export function PeopleSearch<T extends { steamId: string; nick: string; avatar: string | null }>({ path, label, actions }: {
  path: string;
  label: string;
  actions: (person: T, clear: () => void) => ReactNode;
}) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<T[] | null>(null);
  const [error, setError] = useState('');
  const search = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setFound(await api<T[]>('GET', `${path}?q=${encodeURIComponent(query)}`));
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const clear = () => { setFound(null); setQuery(''); };
  return (
    <div className="search">
      <form onSubmit={search}>
        <label>{label}
          <span className="row">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} minLength={2} maxLength={200} placeholder="Nick lub SteamID" required />
            <button className="quiet">Szukaj</button>
          </span>
        </label>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {found?.length === 0 && <p className="muted">Nie ma takiego konta. Ta osoba musi się najpierw raz zalogować na stronie.</p>}
      {found && found.length > 0 && (
        <ul className="list">
          {found.map((person) => (
            <li key={person.steamId} className="row">
              <Avatar src={person.avatar} name={person.nick} />
              <PersonName person={person} />
              <span className="actions">{actions(person, clear)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Nick da się podrobić, więc obok stoi link do profilu Steam. */
export function PersonName({ person }: { person: { nick: string; steamId: string } }) {
  return (
    <div className="nick grow">
      <strong>{person.nick || 'Bez konta na stronie'}</strong>
      <div className="small">
        <a className="muted" href={`https://steamcommunity.com/profiles/${person.steamId}`} target="_blank" rel="noreferrer">{person.steamId}</a>
      </div>
    </div>
  );
}
