import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router-dom';
import type { Session } from '../../src/shared/api.ts';
import { AccountPage } from './AccountPage.tsx';
import { AdminPage } from './AdminPage.tsx';
import { api, messageOf } from './api.ts';
import { ArchivePage } from './ArchivePage.tsx';
import { CommandsPage } from './CommandsPage.tsx';
import { formatDate } from './format.ts';
import { Home } from './Home.tsx';
import { InvitePage } from './InvitePage.tsx';
import { NoticeBell, NotificationsPage } from './NotificationsPage.tsx';
import { PlayerPage } from './PlayerPage.tsx';
import { PrivacyPage } from './PrivacyPage.tsx';
import { RankingPage } from './RankingPage.tsx';
import { Avatar, SessionContext } from './session.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';
import { TeamPage } from './TeamPage.tsx';
import { TournamentInvitePage } from './TournamentInvitePage.tsx';
import { NewTournamentPage, TournamentPage } from './TournamentPage.tsx';

const REFRESH_MS = 60_000;

export function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    try {
      const next = await api<Session>('GET', '/session');
      // Ten sam obiekt przy braku zmian oszczędza rysowania całej strony.
      setSession((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  const loggedIn = Boolean(session?.user);
  useEffect(() => {
    if (!loggedIn) return;
    // Licznik powiadomień; nieudane odświeżenie pomijamy.
    const update = async () => {
      if (document.hidden) return;
      const next = await api<Session>('GET', '/session').catch(() => null);
      if (next) setSession((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    const timer = setInterval(update, REFRESH_MS);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [loggedIn]);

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
      <header><div className="bar">
        <Link to="/" className="brand"><img src="/icon.svg" alt="" width="32" height="32" />Do Trzynastu</Link>
        <nav aria-label="Strona">
          <NavLink to="/" end>Turnieje</NavLink>
          <NavLink to="/ranking">Ranking</NavLink>
          <NavLink to="/archiwum">Archiwum</NavLink>
          {session.user?.isOrganizer && <NavLink to="/nowy-turniej">Nowy turniej</NavLink>}
          {session.user?.isAdmin && (
            <NavLink to="/administracja">
              Administracja{session.user.toModerate > 0 && <span className="count" aria-label={`, do sprawdzenia: ${session.user.toModerate}`}>{session.user.toModerate}</span>}
            </NavLink>
          )}
        </nav>
        <ThemeToggle />
        {session.user && <NoticeBell unread={session.user.unread} />}
        {session.user && (
          <div className="row">
            <Link to="/konto" className="row account" title="Twoje konto">
              <Avatar src={session.user.avatar} name={session.user.nick} />
              <span className="nick">{session.user.nick}</span>
            </Link>
            <button className="quiet" onClick={logOut}>Wyloguj</button>
          </div>
        )}
      </div></header>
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
          <Route path="/gracze/:id" element={<PlayerPage />} />
          <Route path="/ranking" element={<RankingPage kind="teams" />} />
          <Route path="/ranking/gracze" element={<RankingPage kind="players" />} />
          <Route path="/ranking/statystyki" element={<RankingPage kind="stats" />} />
          <Route path="/dolacz/:token" element={<InvitePage />} />
          <Route path="/zaproszenie/:slug/:token" element={<TournamentInvitePage />} />
          <Route path="/turnieje/:slug/:tab?" element={<TournamentPage />} />
          <Route path="/archiwum" element={<ArchivePage />} />
          <Route path="/nowy-turniej" element={<NewTournamentPage />} />
          <Route path="/administracja" element={<AdminPage />} />
          <Route path="/powiadomienia" element={<NotificationsPage />} />
          <Route path="/konto" element={<AccountPage />} />
          <Route path="/komendy" element={<CommandsPage />} />
          <Route path="/prywatnosc" element={<PrivacyPage />} />
          <Route path="*" element={<><h1>Nie ma takiej strony</h1><Link to="/">Wróć na stronę główną</Link></>} />
        </Routes>
      </main>
      <footer><span>Do Trzynastu</span><Link to="/prywatnosc">Polityka prywatności</Link></footer>
      </div>
    </SessionContext>
  );
}
