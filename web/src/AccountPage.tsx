import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, messageOf } from './api.ts';
import { LoginBox } from './LoginBox.tsx';
import { OrganizerRequestForm } from './OrganizerRequestForm.tsx';
import { Avatar, useSession } from './session.tsx';
import { useTitle } from './useTitle.ts';

export function AccountPage() {
  const { user, refresh } = useSession();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useTitle('Twoje konto');
  if (!user) return <><h1>Twoje konto</h1><p>Zaloguj się, żeby zobaczyć swoje konto.</p><LoginBox /></>;

  const remove = async () => {
    if (!window.confirm(`Usunąć konto ${user.nick}? Tego nie da się cofnąć.`)) return;
    setBusy(true);
    setError('');
    try {
      await api('DELETE', '/auth/account');
      navigate('/');
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };
  return (
    <>
      <h1>Twoje konto</h1>
      <section className="row">
        <Avatar src={user.avatar} name={user.nick} size="large" />
        <div className="nick">
          <strong>{user.nick}</strong>
          <div className="muted small">Nick i avatar pochodzą ze Steama. Odświeżają się przy logowaniu.</div>
          <Link to={`/gracze/${user.id}`}>Twój profil publiczny</Link>
        </div>
      </section>
      {!user.isOrganizer && (
        <section>
          <h2>Organizowanie turniejów</h2>
          <p>Turnieje tworzą organizatorzy. Rolę nadaje administrator strony.</p>
          <OrganizerRequestForm />
        </section>
      )}
      <section>
        <h2>Usunięcie konta</h2>
        <p>Skasujemy Twój SteamID, nick, avatar i miejsce w drużynach. W rozegranych turniejach zostanie „Usunięty gracz”, a zgłoszenia do turniejów przed startem stracą Cię ze składu.</p>
        <p className="muted">Jeśli jesteś kapitanem drużyny z innymi graczami, najpierw przekaż komuś opaskę. Jeśli masz bana, on zostaje. Szczegóły są w <Link to="/prywatnosc">polityce prywatności</Link>.</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="quiet danger" disabled={busy} onClick={remove}>Usuń konto</button>
      </section>
    </>
  );
}
