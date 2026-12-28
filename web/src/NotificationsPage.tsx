import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Notice, NoticeKind } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { formatDate } from './format.ts';
import { LoginBox } from './LoginBox.tsx';
import { useSession } from './session.tsx';
import { useTitle } from './useTitle.ts';

/** Treść i zakładka turnieju, w której jest dana sprawa. */
const TEXTS: Record<NoticeKind, [tab: string, text: (teams: string, at: string) => string]> = {
  signup: ['/panel', (teams) => `Nowe zgłoszenie drużyny ${teams}.`],
  dispute: ['/mecze', (teams) => `Sporny wynik: ${teams}. Potrzebna Twoja decyzja.`],
  call: ['/mecze', (teams) => `Drużyna wzywa sędziego: ${teams}.`],
  accepted: ['', (teams) => `Drużyna ${teams} jest przyjęta do turnieju.`],
  rejected: ['', (teams) => `Drużyna ${teams} nie zagra w tym turnieju.`],
  check_in: ['', (_, at) => `Potwierdź obecność drużyny. Start: ${at}.`],
  proposal: ['/mecze', (teams, at) => `Rywal proponuje termin: ${at} (${teams}).`],
  report: ['/mecze', (teams) => `Rywal zgłosił wynik: ${teams}. Potwierdź go albo zgłoś spór.`],
  report_reminder: ['/mecze', (teams) => `Wynik nadal czeka na Twoje potwierdzenie: ${teams}.`],
  start: ['/mecze', () => 'Turniej wystartował.'],
  enter: ['/mecze', () => 'Wchodzicie do gry! Ruszyła faza, od której zaczynacie.'],
  advance: ['/mecze', () => 'Gracie dalej! Ruszyła następna faza.'],
  opponent: ['/mecze', (teams, at) => `Nowy mecz: ${teams}${at && `, ${at}`}.`],
  date: ['/mecze', (teams, at) => `Termin meczu ${teams}: ${at}.`],
  date_off: ['/mecze', (teams) => `Odwołany termin meczu ${teams}.`],
  soon: ['/mecze', (teams, at) => `Zbliża się mecz ${teams}: ${at}.`],
  announcement: ['', () => 'Nowe ogłoszenie organizatora.'],
};

export function NotificationsPage() {
  const { user, refresh } = useSession();
  const [notices, setNotices] = useState<Notice[] | null>(null);
  const [error, setError] = useState('');
  useTitle('Powiadomienia');
  const id = user?.id;
  const unread = user?.unread;
  useEffect(() => {
    if (id === undefined) return;
    let current = true;
    void (async () => {
      try {
        const found = await api<Notice[]>('GET', '/notifications');
        if (!current) return;
        // Nowe zostają wyróżnione, dopóki strona jest otwarta, choć na serwerze są już przeczytane.
        setNotices((shown) => found.map((entry) => ({
          ...entry, read: entry.read && !shown?.some((old) => old.id === entry.id && !old.read),
        })));
        if (found.some((entry) => !entry.read)) {
          await api('PUT', '/notifications/read', { upTo: found[0]!.id });
          await refresh();
        }
      } catch (cause) {
        if (current) setError(messageOf(cause));
      }
    })();
    return () => { current = false; };
  }, [id, unread, refresh]);

  if (!user) return <><h1>Powiadomienia</h1><p>Zaloguj się, żeby zobaczyć swoje powiadomienia.</p><LoginBox /></>;
  return (
    <>
      <h1>Powiadomienia</h1>
      {error && <p className="error" role="alert">{error}</p>}
      <section style={{ marginTop: 20 }}>
      {notices === null ? !error && <p className="muted">Wczytuję…</p>
        : notices.length === 0 ? <p className="muted">Nic tu jeszcze nie ma. Damy znać o rywalach, terminach, wynikach do potwierdzenia i ogłoszeniach.</p> : (
          <ul className="list">
            {notices.map(({ id: key, kind, tournament, teams, at, createdAt, read }) => {
              const [tab, text] = TEXTS[kind];
              return (
                <li key={key} className={read ? undefined : 'unread'}>
                  <Link to={`/turnieje/${tournament.slug}${tab}`} className="case">
                    <span className="muted small">{!read && <strong className="new">Nowe</strong>}{formatDate(createdAt)} · {tournament.name}</span>
                    <strong>{text(teams.join(' – '), at ? formatDate(at) : '')}</strong>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      <p className="muted small">Pokazujemy 50 ostatnich, a po 30 dniach je kasujemy.</p>
      </section>
    </>
  );
}

/** Dzwonek w nagłówku z liczbą nieprzeczytanych. */
export function NoticeBell({ unread }: { unread: number }) {
  const label = unread > 0 ? `Powiadomienia, nowych: ${unread}` : 'Powiadomienia';
  return (
    <Link to="/powiadomienia" className="bell" aria-label={label} title={label}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7 2.5 7h-17S6 15 6 9zM10 20a2.2 2.2 0 0 0 4 0" />
      </svg>
      {unread > 0 && <span className="count">{unread > 99 ? '99+' : unread}</span>}
    </Link>
  );
}
