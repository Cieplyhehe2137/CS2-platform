import { useState } from 'react';
import type { FormEvent } from 'react';
import type { Team } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';

/** Tworzy drużynę albo, gdy dostanie istniejącą, zmienia jej nazwę i tag; `asAdmin` także cudzej. */
export function TeamForm({ team, asAdmin = false, onSaved }: { team?: Team; asAdmin?: boolean; onSaved: (team: Team) => void }) {
  const [name, setName] = useState(team?.name ?? '');
  const [tag, setTag] = useState(team?.tag ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (team && asAdmin) await api('PUT', `/admin/teams/${team.id}`, { name, tag });
      onSaved(await (team && asAdmin ? api<Team>('GET', `/teams/${team.id}`) : team
        ? api<Team>('PATCH', `/teams/${team.id}`, { name, tag })
        : api<Team>('POST', '/teams', { name, tag })));
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="card" onSubmit={save}>
      <label>
        Nazwa drużyny
        <input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={32} required />
      </label>
      <label>
        Tag (2-5 znaków)
        <input value={tag} onChange={(e) => setTag(e.target.value)} minLength={2} maxLength={5} required />
      </label>
      <button disabled={busy}>{team ? 'Zapisz' : 'Załóż drużynę'}</button>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}
