import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { HalfMap } from './HalfMap.tsx';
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
        <div className="intro">
          <h1>Gramy do trzynastu</h1>
          <HalfMap />
          <div className="intro-text">
            <p className="lead">Turnieje CS2 dla Twojej społeczności. Załóż drużynę, zbierz piątkę i zapisz się na najbliższy.</p>
            <div className="login">
              {params.has('logowanie') && (
                <p className="error" role="alert">Logowanie przez Steam się nie udało. Spróbuj jeszcze raz.</p>
              )}
              <LoginBox />
            </div>
          </div>
        </div>
        <h2>Turnieje</h2>
        <TournamentList />
      </>
    );
  }
  const newTeam = <TeamForm onSaved={async (team) => { await refresh(); navigate(`/druzyny/${team.id}`); }} />;
  return (
    <div className="columns">
      <section>
        <div className="row wrap">
          <h1>Turnieje</h1>
          {user.isOrganizer && <Link className="button end" to="/nowy-turniej">Utwórz turniej</Link>}
        </div>
        <div style={{ marginTop: 24 }}><TournamentList /></div>
        {!user.isOrganizer && <p className="muted">Chcesz zrobić własny turniej? <Link to="/konto">Poproś o rolę organizatora</Link>.</p>}
      </section>
      <aside>
        <h2>Twoje drużyny</h2>
        {user.teams.length === 0
          ? <><p className="muted">Nie masz jeszcze drużyny. Załóż własną albo poproś kapitana o link z zaproszeniem.</p>{newTeam}</>
          : (
            <>
              <ul className="list">
                {user.teams.map((team) => (
                  <li key={team.id}>
                    <Link to={`/druzyny/${team.id}`} className="row">
                      <Avatar src={team.logoUrl} name={team.tag} />
                      <strong className="nick">{team.name}</strong>
                      {team.isCaptain && <span className="muted small end">Kapitan</span>}
                    </Link>
                  </li>
                ))}
              </ul>
              <details style={{ marginTop: 16 }}><summary>Załóż kolejną drużynę</summary>{newTeam}</details>
            </>
          )}
      </aside>
    </div>
  );
}
