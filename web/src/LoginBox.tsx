import { useState } from 'react';
import type { FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, messageOf } from './api.ts';
import { useSession } from './session.tsx';

export function LoginBox() {
  const { devLogin, refresh } = useSession();
  const { pathname } = useLocation();
  const [nick, setNick] = useState('');
  const [error, setError] = useState('');

  const logIn = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await api('POST', '/auth/dev', { nick });
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  return (
    <>
      <a className="button" href={`/api/auth/steam?next=${encodeURIComponent(pathname)}`}>Zaloguj się przez Steam</a>
      <p className="muted small">Zapiszemy Twój SteamID, nick i avatar. Będą widoczne publicznie. <Link to="/prywatnosc">Polityka prywatności</Link></p>
      {devLogin && (
        <details>
        <summary className="muted small">Logowanie testowe (tylko lokalnie)</summary>
        <form className="card" onSubmit={logIn}>
          <label>
            Nick
            <input value={nick} onChange={(e) => setNick(e.target.value)} placeholder="Dowolny nick" maxLength={32} required />
          </label>
          <button>Zaloguj testowo</button>
          {error && <p className="error" role="alert">{error}</p>}
        </form>
        </details>
      )}
    </>
  );
}
