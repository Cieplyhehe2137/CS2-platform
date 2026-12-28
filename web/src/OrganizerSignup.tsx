import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { allowedTeamCounts, splitByStage } from '../../src/shared/tournament.ts';
import type { Registration, Tournament } from '../../src/shared/tournament.ts';
import { api, messageOf } from './api.ts';
import { GroupSplit } from './GroupSplit.tsx';
import { InviteTools } from './InviteTools.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { OrganizerTools } from './OrganizerTools.tsx';
import { moved, SeedInput } from './SeedInput.tsx';
import { TeamRow } from './TeamsTab.tsx';
import { TournamentForm } from './TournamentForm.tsx';

/** Swiss przyjmuje pojedyncze liczby, reszta przedział. */
const describeCounts = (counts: number[]) =>
  (counts.length > 2 ? `od ${counts[0]} do ${counts.at(-1)}` : counts.join(' lub '));

/** Panel organizatora przed startem: publikacja, zgłoszenia, rozstawienie i start. */
export function OrganizerSignup({ tournament, busy, change, path, setTournament, setError }: PlayProps & {
  path: string;
  setTournament: (tournament: Tournament) => void;
  setError: (message: string) => void;
}) {
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const withStatus = (status: string) => tournament.registrations.filter((entry) => entry.status === status);
  const accepted = withStatus('accepted');
  const pending = withStatus('pending');
  const rejected = withStatus('rejected');
  const absent = accepted.filter((entry) => !entry.checkedIn);
  const counts = allowedTeamCounts(tournament.stages).filter((count) => count <= tournament.maxTeams);
  const rightCount = counts.includes(accepted.length);
  const [first] = tournament.stages;
  const entering = splitByStage(tournament.stages, accepted);

  const remove = async () => {
    if (!window.confirm(`Usunąć turniej ${tournament.name} razem ze zgłoszeniami? Tego nie da się cofnąć.`)) return;
    try {
      await api('DELETE', path);
      navigate('/');
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const start = () => {
    const missing = absent.length > 0 && tournament.checkInOpen
      ? `Obecności nie potwierdzili: ${absent.map((entry) => entry.team.name).join(', ')}.\n\n` : '';
    const question = pending.length > 0
      ? `Wystartować turniej? Zapisy się zakończą, a oczekujące zgłoszenia (${pending.length}) zostaną odrzucone.`
      : 'Wystartować turniej? Potem nie zmienisz formatu ani drużyn, a skład tylko awaryjnie.';
    if (window.confirm(missing + question)) void change('POST', '/start');
  };
  const move = (from: number, to: number) =>
    void change('PUT', '/seeds', { registrationIds: moved(accepted.map((entry) => entry.id), from, to) });
  const decide = (entry: Registration, status: 'accepted' | 'rejected', label: string) => {
    const save = () => {
      if (entry.status === 'accepted' && !window.confirm(`Usunąć drużynę ${entry.team.name} z listy przyjętych?`)) return;
      void change('PUT', `/registrations/${entry.id}/status`, { status });
    };
    return <button className={status === 'accepted' ? 'quiet' : 'quiet danger'} disabled={busy} onClick={save}>{label}</button>;
  };

  return (
    <section>
      <h2>Panel organizatora</h2>
      {tournament.status === 'draft' && <p className="muted">Ten szkic widzą tylko organizatorzy. {tournament.inviteOnly ? 'Po publikacji zaprosisz drużyny.' : 'Publikacja otwiera zapisy.'}</p>}
      {tournament.status === 'published' && !tournament.registrationOpen && (
        rightCount
          ? <p>{tournament.inviteOnly ? 'Liczba drużyn pasuje do formatu.' : 'Zapisy są zamknięte, a liczba drużyn pasuje do formatu.'}</p>
          : tournament.inviteOnly
            ? <p>Przyjętych drużyn: {accepted.length}. Turniej wystartuje przy tej liczbie: {describeCounts(counts)}.</p>
          : <p className="error">
              Przy {accepted.length} przyjętych drużynach ten format nie ruszy.
              {' '}Potrzeba: {describeCounts(counts)}.
              {' '}Zmień format, zaproś drużyny albo otwórz zapisy, ustawiając późniejszy termin.
            </p>
      )}
      <div className="row wrap">
        {tournament.status === 'draft' && <button disabled={busy} onClick={() => change('POST', '/publish')}>{tournament.inviteOnly ? 'Opublikuj turniej' : 'Opublikuj i otwórz zapisy'}</button>}
        {tournament.status === 'published' && rightCount && <button disabled={busy} onClick={start}>Wystartuj turniej</button>}
        {tournament.registrationOpen && (
          <button className="quiet" disabled={busy} onClick={() => window.confirm('Zamknąć zapisy teraz?') && change('POST', '/close-registration')}>Zamknij zapisy</button>
        )}
        <button className="quiet" onClick={() => setEditing(!editing)}>{editing ? 'Anuluj zmiany' : 'Zmień ustawienia'}</button>
        {tournament.isOwner && <button className="quiet danger" onClick={remove}>Usuń turniej</button>}
      </div>
      {editing && <TournamentForm tournament={tournament} onSaved={(saved) => { setTournament(saved); setEditing(false); }} />}
      {tournament.status === 'published' && <InviteTools tournament={tournament} busy={busy} change={change} />}
      {pending.length > 0 && (
        <>
          <h3>Do decyzji <span className="muted">{pending.length}</span></h3>
          <ul className="list">
            {pending.map((entry) => (
              <TeamRow key={entry.id} entry={entry} actions={<>{decide(entry, 'accepted', 'Przyjmij')}{decide(entry, 'rejected', 'Odrzuć')}</>} />
            ))}
          </ul>
        </>
      )}
      <h3>Przyjęte <span className="muted">{accepted.length}/{tournament.maxTeams}</span></h3>
      <p className="muted">
        {accepted.length === 0 ? 'Żadna drużyna nie została jeszcze przyjęta.' : 'Kolejność to rozstawienie: 1 to teoretycznie najsilniejsza drużyna. Numer możesz wpisać, a reszta się przesunie.'}
      </p>
      {tournament.checkInOpen && accepted.length > 0 && (
        <p>
          Obecność potwierdziło {accepted.length - absent.length} z {accepted.length} drużyn.
          {absent.length > 0 && ' Drużynę, która się nie zgłosi, możesz usunąć przed startem.'}
        </p>
      )}
      <ol className="list">
        {accepted.map((entry, index) => (
          <TeamRow key={entry.id} entry={entry} seed={(
            <SeedInput index={index} count={accepted.length} name={entry.team.name} disabled={busy} onMove={(to) => move(index, to)} />
          )} actions={(
            <>
              {tournament.checkInOpen && (
                <label className="check">
                  <input type="checkbox" checked={entry.checkedIn} disabled={busy}
                    onChange={() => change('PUT', `/registrations/${entry.id}/check-in`, { checkedIn: !entry.checkedIn })} />
                  Obecni
                </label>
              )}
              <button className="quiet" aria-label={`${entry.team.name}: wyżej`} disabled={busy || index === 0} onClick={() => move(index, index - 1)}>↑</button>
              <button className="quiet" aria-label={`${entry.team.name}: niżej`} disabled={busy || index === accepted.length - 1} onClick={() => move(index, index + 1)}>↓</button>
              {decide(entry, 'rejected', 'Usuń')}
            </>
          )} />
        ))}
      </ol>
      {rightCount && entering.map((entries, index) => (index > 0 && entries.length > 0
        ? <p key={index}><strong>Od fazy {index + 1}:</strong> {entries.map((entry) => entry.team.name).join(', ')}</p> : null))}
      {(first?.format === 'groups' || first?.format === 'group_brackets') && first.groups > 1 && rightCount && (
        <GroupSplit names={entering[0]!.map((entry) => entry.team.name)} groups={first.groups} />
      )}
      {rejected.length > 0 && (
        <>
          <h3>Odrzucone <span className="muted">{rejected.length}</span></h3>
          <ul className="list">
            {rejected.map((entry) => <TeamRow key={entry.id} entry={entry} actions={decide(entry, 'accepted', 'Jednak przyjmij')} />)}
          </ul>
        </>
      )}
      <OrganizerTools tournament={tournament} busy={busy} change={change} />
    </section>
  );
}
