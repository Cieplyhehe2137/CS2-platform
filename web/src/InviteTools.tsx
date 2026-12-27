import { useState } from 'react';
import type { FormEvent } from 'react';
import type { FoundTeam } from '../../src/shared/api.ts';
import { MAX_PLAYERS } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { CopyLink } from './CopyLink.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { Avatar } from './session.tsx';

/** Drużyny, które nie zgłaszają się same: dopisuje je organizator albo wchodzą z zaproszenia. */
export function InviteTools({ tournament, busy, change }: PlayProps) {
  const [note, setNote] = useState('');
  const { invites, inviteOnly, slug } = tournament;
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (await change('POST', '/invites', { note })) setNote('');
  };
  return (
    <>
      <details open={inviteOnly}>
        <summary>Zaproszenia ({invites.length})</summary>
        <p className="muted">Link działa raz. Kapitan, który go otworzy, wybiera swoją drużynę i od razu jest przyjęty, także po końcu zapisów.</p>
        <ul className="list">
          {invites.map((invite) => (
            <li key={invite.id} className="row wrap invite">
              <strong className="nick">{invite.note || 'Bez podpisu'}</strong>
              <CopyLink label={`Zaproszenie: ${invite.note || 'bez podpisu'}`} url={`${window.location.origin}/zaproszenie/${slug}/${invite.token}`} />
              <button className="quiet danger" disabled={busy}
                onClick={() => window.confirm('Usunąć to zaproszenie? Link przestanie działać.') && change('DELETE', `/invites/${invite.id}`)}>Usuń</button>
            </li>
          ))}
        </ul>
        <form className="search" onSubmit={create}>
          <label>Dla kogo (widzą to tylko organizatorzy)
            <span className="row">
              <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={60} placeholder="np. Wilki" />
              <button className="quiet" disabled={busy}>Utwórz link</button>
            </span>
          </label>
        </form>
      </details>
      <details>
        <summary>Dodaj drużynę</summary>
        <p className="muted">Drużyna musi już istnieć na stronie. Trafi od razu do przyjętych, z obecnym składem, a jej kapitan może ją wypisać przed startem.</p>
        <TeamSearch tournament={tournament} busy={busy} change={change} />
      </details>
    </>
  );
}

function TeamSearch({ tournament, busy, change }: PlayProps) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<FoundTeam[] | null>(null);
  const [error, setError] = useState('');
  const accepted = new Set(tournament.registrations.filter((entry) => entry.status === 'accepted').map((entry) => entry.team.id));
  const search = async (event: FormEvent) => {
    event.preventDefault();
    try {
      setFound(await api<FoundTeam[]>('GET', `/teams?q=${encodeURIComponent(query)}`));
      setError('');
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  return (
    <div className="search">
      <form onSubmit={search}>
        <label>Nazwa albo tag drużyny
          <span className="row">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} minLength={2} maxLength={32} required />
            <button className="quiet">Szukaj</button>
          </span>
        </label>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {found?.length === 0 && <p className="muted">Nie ma takiej drużyny. Kapitan musi ją najpierw założyć, a Ty możesz mu wysłać zaproszenie.</p>}
      {found && found.length > 0 && (
        <ul className="list">
          {found.map((team) => (
            <li key={team.id} className="row">
              <Avatar src={team.logoUrl} name={team.tag} />
              <div className="nick grow">
                <a href={`/druzyny/${team.id}`} target="_blank" rel="noreferrer"><strong>{team.name}</strong></a>
                <div className="muted small">Kapitan: {team.captain}. Graczy w składzie: {team.players}/{MAX_PLAYERS}</div>
              </div>
              <span className="actions">
                {accepted.has(team.id) ? <span className="muted small">Już przyjęta</span>
                  : team.players < MAX_PLAYERS ? <span className="muted small">Niepełny skład</span>
                    : <button className="quiet" disabled={busy} onClick={() => change('POST', '/teams', { teamId: team.id })}>Dodaj</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
