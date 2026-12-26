import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { LoginBox } from './LoginBox.tsx';
import { Avatar, useSession } from './session.tsx';
import { TeamForm } from './TeamForm.tsx';
import { TournamentList } from './TournamentList.tsx';

export function Home() {
  const { user, refresh } = useSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  if (!user) {
    return (
      <>
        <h1>Turnieje CS2 dla Twojej społeczności</h1>
        <p className="muted">Zaloguj się, żeby założyć drużynę i zebrać skład.</p>
        {params.has('logowanie') && (
          <p className="error" role="alert">Logowanie przez Steam się nie udało. Spróbuj jeszcze raz.</p>
        )}
        <LoginBox />
        <h2>Turnieje</h2>
        <TournamentList />
      </>
    );
  }
  return (
    <>
      <h1>Turnieje</h1>
      <TournamentList />
      {user.isOrganizer && <p><Link className="button" to="/nowy-turniej">Utwórz turniej</Link></p>}
      <h2>Twoje drużyny</h2>
      {user.teams.length === 0 && (
        <p className="muted">Nie masz jeszcze drużyny. Załóż własną albo poproś kapitana o link z zaproszeniem.</p>
      )}
      <ul className="list">
        {user.teams.map((team) => (
          <li key={team.id}>
            <Link to={`/druzyny/${team.id}`} className="row">
              <Avatar src={team.logoUrl} name={team.tag} />
              <strong className="nick">{team.name}</strong>
              <span className="muted">{team.tag}</span>
            </Link>
          </li>
        ))}
      </ul>
      <h2>Nowa drużyna</h2>
      <TeamForm onSaved={async (team) => { await refresh(); navigate(`/druzyny/${team.id}`); }} />
    </>
  );
}
