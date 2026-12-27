import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Moderation } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { formatDate } from './format.ts';
import { PersonName } from './PeopleSearch.tsx';
import { RichText } from './RichText.tsx';
import { Avatar, useSession } from './session.tsx';

const ACTIONS: Record<string, string> = {
  organizer_grant: 'Nadanie roli organizatora',
  organizer_revoke: 'Odebranie roli organizatora',
  request_reject: 'Odrzucony wniosek o rolę organizatora',
  ban: 'Ban',
  unban: 'Zdjęcie bana',
  reports_close: 'Zamknięte zgłoszenia',
  team_rename: 'Zmiana nazwy drużyny',
  team_logo: 'Usunięte logo drużyny',
  tournament_hide: 'Ukryty turniej',
  tournament_show: 'Odkryty turniej',
  tournament_unrank: 'Turniej wyłączony z rankingu',
  tournament_rank: 'Turniej znów w rankingu',
};

/** Wnioski, zgłoszenia, ukryte turnieje i historia decyzji. `onChange` odświeża resztę panelu. */
export function ModerationCases({ onChange, revision }: { onChange: () => void; revision: unknown }) {
  const { refresh } = useSession();
  const [cases, setCases] = useState<Moderation | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Moderation>('GET', '/admin/moderation').then(setCases, (cause) => setError(messageOf(cause))), []);
  // Zmiany w pozostałej części panelu też trafiają do historii.
  useEffect(() => void load(), [load, revision]);

  const send = async (method: string, path: string, body?: object) => {
    setBusy(true);
    setError('');
    try {
      await api(method, path, body);
      onChange();
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    }
    await load();
    setBusy(false);
  };
  if (!cases) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;
  const { requests, reports, hidden, log } = cases;
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      <section>
        <h2>Zgłoszenia <span className="muted">{reports.length}</span></h2>
        {reports.length === 0 ? <p className="muted">Nic nie czeka na sprawdzenie.</p>
          : <p className="muted">Nazwę i logo drużyny poprawisz na jej stronie, a turniej ukryjesz na stronie turnieju. Gracza zbanujesz niżej.</p>}
        <ul className="list">
          {reports.map(({ kind, id, name, path, entries }) => (
            <li key={`${kind}/${id}`} className="case">
              <div className="row wrap">
                <strong className="nick grow">{kind === 'teams' ? 'Drużyna' : 'Turniej'}: <Link to={path}>{name}</Link></strong>
                <button className="quiet" disabled={busy} onClick={() => send('DELETE', `/admin/reports/${kind}/${id}`)}>Załatwione</button>
              </div>
              {entries.map((entry, index) => (
                <div key={index}><span className="muted small">{formatDate(entry.createdAt)} · {entry.reporter}</span><RichText text={entry.reason} /></div>
              ))}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2>Chcą organizować turnieje <span className="muted">{requests.length}</span></h2>
        {requests.length === 0 && <p className="muted">Nie ma nowych wniosków.</p>}
        <ul className="list">
          {requests.map(({ user, note, createdAt }) => (
            <li key={user.id} className="case">
              <div className="row wrap">
                <Avatar src={user.avatar} name={user.nick} />
                <PersonName person={user} />
                <span className="actions">
                  <button disabled={busy} onClick={() => send('PUT', `/admin/organizer-requests/${user.id}`, { accept: true })}>Zrób organizatorem</button>
                  <button className="quiet danger" disabled={busy}
                    onClick={() => window.confirm(`Odrzucić wniosek: ${user.nick}?`) && send('PUT', `/admin/organizer-requests/${user.id}`, { accept: false })}>Odrzuć</button>
                </span>
              </div>
              <div><span className="muted small">{formatDate(createdAt)}</span><RichText text={note} /></div>
            </li>
          ))}
        </ul>
      </section>
      {hidden.length > 0 && (
        <section>
          <h2>Ukryte turnieje <span className="muted">{hidden.length}</span></h2>
          <ul className="list">
            {hidden.map(({ slug, name, reason }) => (
              <li key={slug} className="case"><strong><Link to={`/turnieje/${slug}`}>{name}</Link></strong><span className="muted">{reason}</span></li>
            ))}
          </ul>
        </section>
      )}
      <details className="report">
        <summary>Historia decyzji</summary>
        {log.length === 0 && <p className="muted">Nie ma jeszcze żadnych decyzji.</p>}
        <ul className="list">
          {log.map((entry) => (
            <li key={entry.id}>
              <span className="muted small">{formatDate(entry.createdAt)} · {entry.actor}</span>
              <div className="nick">{[ACTIONS[entry.action] ?? entry.action, entry.subject].filter(Boolean).join(' · ')}</div>
            </li>
          ))}
        </ul>
      </details>
    </>
  );
}
