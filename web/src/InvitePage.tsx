import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { Invite, Team } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { LoginBox } from './LoginBox.tsx';
import { Avatar, useSession } from './session.tsx';

export function InvitePage() {
  const { token = '' } = useParams();
  const { user, refresh } = useSession();
  const navigate = useNavigate();
  const [invite, setInvite] = useState<Invite | null>(null);
  const [error, setError] = useState('');
  const path = `/invites/${encodeURIComponent(token)}`;

  useEffect(() => {
    let current = true;
    api<Invite>('GET', path).then(
      (found) => current && setInvite(found),
      (cause) => current && setError(messageOf(cause)),
    );
    return () => { current = false; };
  }, [path, user?.id]);

  const join = async () => {
    try {
      const team = await api<Team>('POST', `${path}/join`);
      await refresh();
      navigate(`/druzyny/${team.id}`, { replace: true });
    } catch (cause) {
      setError(messageOf(cause));
    }
  };

  if (!invite) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;
  const { team } = invite;
  return (
    <>
      <div className="hero">
      <p className="context">Zaproszenie do drużyny</p>
      <div className="row">
        <Avatar src={team.logoUrl} name={team.tag} size="large" />
        <h1>{team.name}</h1>
      </div>
      </div>
      {invite.alreadyMember
        ? <p>Jesteś już w tej drużynie. <Link to={`/druzyny/${team.id}`}>Przejdź do niej</Link></p>
        : invite.full
          ? <p>Skład tej drużyny jest pełny. Kapitan musi najpierw zwolnić miejsce.</p>
          : user
            ? <button onClick={join}>Dołącz do drużyny</button>
            : <LoginBox />}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
