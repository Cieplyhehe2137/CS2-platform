import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import type { TournamentInvite } from '../../src/shared/api.ts';
import { api, messageOf } from './api.ts';
import { formatDate } from './format.ts';
import { LoginBox } from './LoginBox.tsx';
import { useSession } from './session.tsx';
import { useTitle } from './useTitle.ts';

/** Jednorazowe zaproszenie drużyny do turnieju. */
export function TournamentInvitePage() {
  const { slug = '', token = '' } = useParams();
  const { user } = useSession();
  const navigate = useNavigate();
  const [invite, setInvite] = useState<TournamentInvite | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const path = `/tournaments/${encodeURIComponent(slug)}/invites/${encodeURIComponent(token)}`;
  useTitle(invite ? `Zaproszenie: ${invite.name}` : 'Zaproszenie');

  useEffect(() => {
    let current = true;
    api<TournamentInvite>('GET', path).then(
      (found) => current && setInvite(found),
      (cause) => current && setError(messageOf(cause)),
    );
    return () => { current = false; };
  }, [path]);

  const accept = async (teamId: number) => {
    setBusy(true);
    try {
      await api('POST', `${path}/accept`, { teamId });
      navigate(`/turnieje/${slug}`, { replace: true });
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };

  if (!invite) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;
  const teams = user?.teams.filter((team) => team.isCaptain) ?? [];
  return (
    <>
      <div className="hero">
        <p className="kicker">Zaproszenie do turnieju</p>
        <h1>{invite.name}</h1>
        <div className="meta-chips">
          <span>Start: <strong>{formatDate(invite.startsAt)}</strong></span>
          <span>Organizator: <strong>{invite.organizer}</strong></span>
        </div>
      </div>
      <p><Link to={`/turnieje/${slug}`}>Zobacz format, drużyny i regulamin</Link></p>
      {invite.full ? <p>Wszystkie miejsca są już zajęte. Napisz do organizatora.</p>
        : !user ? <><p>Zaloguj się jako kapitan, żeby przyjąć zaproszenie.</p><LoginBox /></>
          : teams.length > 0 ? (
            <>
              <p>Drużyna zostanie od razu przyjęta, z obecnym składem. Link zadziała tylko raz.</p>
              <div className="row wrap">
                {teams.map((team) => <button key={team.id} disabled={busy} onClick={() => accept(team.id)}>Zagraj jako {team.name}</button>)}
              </div>
            </>
          ) : <p>Zaproszenie przyjmuje kapitan. <Link to="/">Załóż drużynę</Link>, zbierz pięciu graczy i wróć do tego linku.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </>
  );
}
