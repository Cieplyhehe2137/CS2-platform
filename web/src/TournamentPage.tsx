import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { allowsTeamCount } from '../../src/shared/tournament.ts';
import type { Registration, RegistrationStatus, Tournament } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { describeStage, formatDate, statusLabel } from './format.ts';
import { LoginBox } from './LoginBox.tsx';
import { OrganizerPlay } from './OrganizerPlay.tsx';
import { PlaySection } from './PlaySection.tsx';
import { Avatar, useSession } from './session.tsx';
import { TournamentForm } from './TournamentForm.tsx';

const STATUS: Record<RegistrationStatus, string> = {
  pending: 'Czeka na decyzję organizatora',
  accepted: 'Przyjęta',
  rejected: 'Odrzucona',
};

export function NewTournamentPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  if (!user?.isOrganizer) return <p>Turnieje mogą tworzyć tylko organizatorzy.</p>;
  return (
    <>
      <h1>Nowy turniej</h1>
      <p className="muted">Najpierw powstanie szkic, który widzisz tylko Ty.</p>
      <TournamentForm onSaved={({ slug }) => navigate(`/turnieje/${slug}`)} />
    </>
  );
}

export function TournamentPage() {
  const { slug = '' } = useParams();
  const { user } = useSession();
  const navigate = useNavigate();
  const [tournament, setTournament] = useState<Tournament | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const path = `/tournaments/${encodeURIComponent(slug)}`;

  useEffect(() => {
    let current = true;
    setTournament(null);
    setEditing(false);
    setError('');
    api<Tournament>('GET', path).then(
      (found) => current && setTournament(found),
      (cause) => current && setError(messageOf(cause)),
    );
    return () => { current = false; };
  }, [path, user?.id]);

  if (!tournament) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;

  /** Zwraca, czy się udało. */
  const change = async (method: string, suffix: string, body?: object): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      setTournament(await api<Tournament>(method, path + suffix, body));
      return true;
    } catch (cause) {
      setError(messageOf(cause));
      window.scrollTo({ top: 0 });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!window.confirm(`Usunąć turniej ${tournament.name} razem ze zgłoszeniami? Tego nie da się cofnąć.`)) return;
    try {
      await api('DELETE', path);
      navigate('/');
    } catch (cause) {
      setError(messageOf(cause));
    }
  };

  const { canManage, registrations } = tournament;
  const beforeStart = tournament.status === 'draft' || tournament.status === 'published';
  const manages = canManage && beforeStart;
  const accepted = registrations.filter((entry) => entry.status === 'accepted');
  const pending = registrations.filter((entry) => entry.status === 'pending');
  const rejected = registrations.filter((entry) => entry.status === 'rejected');
  const mine = registrations.filter((entry) => entry.mine);
  const free = user?.teams.filter((team) => team.isCaptain && !mine.some((entry) => entry.team.id === team.id)) ?? [];

  const move = (index: number, step: number) => {
    const order = accepted.map((entry) => entry.id);
    [order[index], order[index + step]] = [order[index + step]!, order[index]!];
    void change('PUT', '/seeds', { registrationIds: order });
  };
  const start = () => {
    const question = pending.length > 0
      ? `Wystartować turniej? Zapisy się zakończą, a oczekujące zgłoszenia (${pending.length}) zostaną odrzucone.`
      : 'Wystartować turniej? Potem nie zmienisz formatu, drużyn ani składów.';
    if (window.confirm(question)) void change('POST', '/start');
  };
  const decide = (entry: Registration, status: 'accepted' | 'rejected', label: string) => {
    const save = () => {
      if (entry.status === 'accepted' && !window.confirm(`Usunąć drużynę ${entry.team.name} z listy przyjętych?`)) return;
      void change('PUT', `/registrations/${entry.id}/status`, { status });
    };
    return (
      <button className={status === 'accepted' ? 'quiet' : 'quiet danger'} disabled={busy} onClick={save}>
        {label}
      </button>
    );
  };
  const teamRow = (entry: Registration, actions?: ReactNode, seed?: number) => (
    <li key={entry.id} className="row">
      {seed !== undefined && <span className="muted seed">{seed}</span>}
      <Avatar src={entry.team.logoUrl} name={entry.team.tag} />
      <div className="nick grow">
        <Link to={`/druzyny/${entry.team.id}`}><strong>{entry.team.name}</strong></Link>
        {entry.withdrawn && <span className="muted small"> (wycofana)</span>}
        <div className="muted small">
          {entry.players.map((player) => player.nick + (player.role === 'substitute' ? ' (rez.)' : '')).join(', ')}
        </div>
      </div>
      {actions && <span className="actions">{actions}</span>}
    </li>
  );

  return (
    <>
      <h1>{tournament.name}</h1>
      <p><span className="badge">{statusLabel(tournament)}</span></p>
      <dl className="facts">
        <dt>Start</dt><dd>{formatDate(tournament.startsAt)}</dd>
        <dt>Koniec zapisów</dt><dd>{formatDate(tournament.registrationEndsAt)}</dd>
        <dt>Format</dt><dd>{tournament.stages.map((stage) => <div key={stage.format}>{describeStage(stage)}</div>)}</dd>
        <dt>Drużyny</dt><dd>{tournament.acceptedTeams}/{tournament.maxTeams}</dd>
        <dt>Organizator</dt><dd>{tournament.organizer}</dd>
      </dl>
      {error && <p className="error" role="alert">{error}</p>}

      {manages && (
        <section>
          <h2>Panel organizatora</h2>
          {tournament.status === 'draft' && <p className="muted">Ten szkic widzisz tylko Ty. Publikacja otwiera zapisy.</p>}
          {tournament.status === 'published' && !tournament.registrationOpen && (
            allowsTeamCount(tournament.stages, accepted.length)
              ? <p>Zapisy są zamknięte, a liczba drużyn pasuje do formatu.</p>
              : <p className="error">
                  Przy {accepted.length} przyjętych drużynach ten format nie ruszy.
                  {tournament.stages[0]?.format === 'swiss' ? ' Swiss wymaga dokładnie 8 lub 16.' : ' Potrzeba od 4 do 16.'}
                  {' '}Zmień format albo otwórz zapisy, ustawiając późniejszy termin.
                </p>
          )}
          <div className="row wrap">
            {tournament.status === 'draft' && <button disabled={busy} onClick={() => change('POST', '/publish')}>Opublikuj i otwórz zapisy</button>}
            {tournament.status === 'published' && allowsTeamCount(tournament.stages, accepted.length) && (
              <button disabled={busy} onClick={start}>Wystartuj turniej</button>
            )}
            {tournament.registrationOpen && (
              <button className="quiet" disabled={busy} onClick={() => window.confirm('Zamknąć zapisy teraz?') && change('POST', '/close-registration')}>Zamknij zapisy</button>
            )}
            <button className="quiet" onClick={() => setEditing(!editing)}>{editing ? 'Anuluj zmiany' : 'Zmień ustawienia'}</button>
            <button className="quiet danger" onClick={remove}>Usuń turniej</button>
          </div>
          {editing && <TournamentForm tournament={tournament} onSaved={(saved) => { setTournament(saved); setEditing(false); }} />}
          {pending.length > 0 && (
            <>
              <h2>Do decyzji <span className="muted">{pending.length}</span></h2>
              <ul className="list">
                {pending.map((entry) => teamRow(entry, <>{decide(entry, 'accepted', 'Przyjmij')}{decide(entry, 'rejected', 'Odrzuć')}</>))}
              </ul>
            </>
          )}
          {rejected.length > 0 && (
            <>
              <h2>Odrzucone <span className="muted">{rejected.length}</span></h2>
              <ul className="list">{rejected.map((entry) => teamRow(entry, decide(entry, 'accepted', 'Jednak przyjmij')))}</ul>
            </>
          )}
        </section>
      )}

      {!beforeStart && canManage && <OrganizerPlay tournament={tournament} busy={busy} change={change} />}
      {!beforeStart && <PlaySection tournament={tournament} busy={busy} change={change} />}

      {tournament.status !== 'draft' && beforeStart && (mine.length > 0 || tournament.registrationOpen) && (
        <section>
          <h2>Twoje zgłoszenie</h2>
          {mine.length > 0 && (
            <ul className="list">
              {mine.map((entry) => (
                <li key={entry.id} className="row">
                  <div className="nick grow">
                    <strong>{entry.team.name}</strong>
                    <div className="muted small">{STATUS[entry.status]}</div>
                  </div>
                  {entry.status !== 'rejected' && (
                    <span className="actions">
                      <button className="quiet" disabled={busy} onClick={() => change('PUT', `/registrations/${entry.id}/roster`)}>Pobierz obecny skład</button>
                      <button className="quiet danger" disabled={busy}
                        onClick={() => window.confirm(`Wypisać drużynę ${entry.team.name} z turnieju?`) && change('DELETE', `/registrations/${entry.id}`)}>
                        Wypisz
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
          {mine.some((entry) => entry.status !== 'rejected') && (
            <p className="muted">Skład w turnieju nie zmienia się sam. Po zmianach w drużynie pobierz go ponownie, najpóźniej przed startem.</p>
          )}
          {tournament.registrationOpen && (
            !user ? <LoginBox />
              : free.length > 0 ? (
                <div className="row wrap">
                  {free.map((team) => (
                    <button key={team.id} disabled={busy} onClick={() => change('POST', '/registrations', { teamId: team.id })}>Zgłoś {team.name}</button>
                  ))}
                </div>
              ) : mine.length === 0 && <p className="muted">Drużynę zgłasza jej kapitan. <Link to="/">Załóż własną</Link> albo poproś swojego kapitana.</p>
          )}
        </section>
      )}

      <section>
        <h2>Drużyny <span className="muted">{accepted.length}/{tournament.maxTeams}</span></h2>
        {accepted.length === 0
          ? <p className="muted">Żadna drużyna nie została jeszcze przyjęta.</p>
          : manages && <p className="muted">Kolejność to rozstawienie: 1 to teoretycznie najsilniejsza drużyna.</p>}
        <ol className="list">
          {accepted.map((entry, index) => teamRow(entry, manages && (
            <>
              <button className="quiet" aria-label={`${entry.team.name}: wyżej`} disabled={busy || index === 0} onClick={() => move(index, -1)}>↑</button>
              <button className="quiet" aria-label={`${entry.team.name}: niżej`} disabled={busy || index === accepted.length - 1} onClick={() => move(index, 1)}>↓</button>
              {decide(entry, 'rejected', 'Usuń')}
            </>
          ), index + 1))}
        </ol>
      </section>

      {tournament.rules && (
        <section>
          <h2>Regulamin</h2>
          <p className="rules">{tournament.rules}</p>
        </section>
      )}
    </>
  );
}
