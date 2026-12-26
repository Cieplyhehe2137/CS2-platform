import { useCallback, useEffect, useState } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import type { Session } from '../../src/shared/api.ts';
import { AccountPage } from './AccountPage.tsx';
import { AdminPage } from './AdminPage.tsx';
import { api, messageOf } from './api.ts';
import { formatDate } from './format.ts';
import { Home } from './Home.tsx';
import { InvitePage } from './InvitePage.tsx';
import { PrivacyPage } from './PrivacyPage.tsx';
import { Avatar, SessionContext } from './session.tsx';
import { TeamPage } from './TeamPage.tsx';
import { NewTournamentPage, TournamentPage } from './TournamentPage.tsx';

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      setSession(await api<Session>('GET', '/session'));
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);

  if (!session) {
    return (
      <main>
        {error
          ? <><p className="error" role="alert">{error}</p><button onClick={refresh}>Spróbuj ponownie</button></>
          : <p className="muted">Wczytuję…</p>}
      </main>
    );
  }
  const logOut = async () => {
    await api('POST', '/auth/logout').catch(() => {});
    await refresh();
  };
  return (
    <SessionContext value={{ ...session, refresh }}>
      <div className="page">
      <header>
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width="34" height="34" />Do Trzynastu</Link>
        {session.user && (
          <div className="row">
            {session.user.isAdmin && <Link to="/administracja">Administracja</Link>}
            <Link to="/konto" className="row account" title="Twoje konto">
              <Avatar src={session.user.avatar} name={session.user.nick} />
              <span className="nick">{session.user.nick}</span>
            </Link>
            <button className="quiet" onClick={logOut}>Wyloguj</button>
          </div>
        )}
      </header>
      <main>
        {session.user?.ban && (
          <p className="notice" role="status">
            <strong>Masz bana {session.user.ban.expiresAt ? `do ${formatDate(session.user.ban.expiresAt)}` : 'bezterminowo'}.</strong>
            {' '}Drużyna z Tobą w składzie nie zgłosi się do turnieju. Powód: {session.user.ban.reason}
          </p>
        )}
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/druzyny/:id" element={<TeamPage />} />
          <Route path="/dolacz/:token" element={<InvitePage />} />
          <Route path="/turnieje/:slug/:tab?" element={<TournamentPage />} />
          <Route path="/nowy-turniej" element={<NewTournamentPage />} />
          <Route path="/administracja" element={<AdminPage />} />
          <Route path="/konto" element={<AccountPage />} />
          <Route path="/prywatnosc" element={<PrivacyPage />} />
          <Route path="*" element={<><h1>Nie ma takiej strony</h1><Link to="/">Wróć na stronę główną</Link></>} />
        </Routes>
      </main>
      <footer><span>Do Trzynastu</span><Link to="/prywatnosc">Polityka prywatności</Link></footer>
      </div>
    </SessionContext>
  );
}
