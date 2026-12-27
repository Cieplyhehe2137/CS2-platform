import { useEffect, useState } from 'react';
import type { ChangeEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { MAX_LOGO_BYTES, MAX_PLAYERS, MAX_SUBSTITUTES } from '../../src/shared/api.ts';
import type { MemberRole, Team, TeamMember } from '../../src/shared/api.ts';
import type { TeamStats } from '../../src/shared/stats.ts';
import { api, messageOf } from './api.ts';
import { CopyLink } from './CopyLink.tsx';
import { formatDate } from './format.ts';
import { ReportForm } from './ReportForm.tsx';
import { Avatar, useSession } from './session.tsx';
import { StatsTable } from './StatsTable.tsx';
import { TeamForm } from './TeamForm.tsx';
import { useStats } from './useStats.ts';
import { useTitle } from './useTitle.ts';

export function TeamPage() {
  const { id = '' } = useParams();
  const { user, refresh } = useSession();
  const navigate = useNavigate();
  const [team, setTeam] = useState<Team | null>(null);
  const [error, setError] = useState('');
  const path = `/teams/${encodeURIComponent(id)}`;
  useTitle(team?.name);

  useEffect(() => {
    let current = true;
    setTeam(null);
    setError('');
    api<Team>('GET', path).then(
      (found) => current && setTeam(found),
      (cause) => current && setError(messageOf(cause)),
    );
    return () => { current = false; };
  }, [path, user?.id]);

  if (!team) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;

  const isCaptain = user?.id === team.captainId;
  const isMember = team.members.some((member) => member.id === user?.id);
  const change = async (method: string, suffix: string, body?: object | File) => {
    setError('');
    try {
      setTeam(await api<Team>(method, path + suffix, body));
      await refresh();
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const ask = (question: string, method: string, suffix: string, body?: object) => {
    if (window.confirm(question)) void change(method, suffix, body);
  };
  const remove = async () => {
    if (!window.confirm(`Usunąć drużynę ${team.name}? Tego nie da się cofnąć.`)) return;
    try {
      await api('DELETE', path);
      await refresh();
      navigate('/');
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const removeLogo = async () => {
    if (!window.confirm(`Usunąć logo drużyny ${team.name}?`)) return;
    try {
      await api('DELETE', `/admin${path}/logo`);
      setTeam({ ...team, logoUrl: null });
    } catch (cause) {
      setError(messageOf(cause));
    }
  };
  const uploadLogo = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_LOGO_BYTES) setError('Logo może mieć najwyżej 512 KB.');
    else void change('PUT', '/logo', file);
  };
  const inviteUrl = `${window.location.origin}/dolacz/${team.inviteToken}`;

  const roster = (role: MemberRole, title: string, limit: number) => {
    const members = team.members.filter((member) => member.role === role);
    return (
      <section>
        <h2>{title} <span className="muted">{members.length}/{limit}</span></h2>
        {members.length === 0 && <p className="muted">Nikogo tu jeszcze nie ma.</p>}
        <ul className="roster">{members.map((member) => <li key={member.id}>{row(member)}</li>)}</ul>
      </section>
    );
  };
  const row = (member: TeamMember) => (
    <>
      <Avatar src={member.avatar} name={member.nick} />
      <a className="nick" href={`https://steamcommunity.com/profiles/${member.steamId}`} target="_blank" rel="noreferrer">{member.nick}</a>
      <span className={member.id === team.captainId ? 'badge' : 'muted small'}>
        {member.id === team.captainId ? 'Kapitan' : member.role === 'player' ? 'Gracz' : 'Rezerwowy'}
      </span>
      {isCaptain && (
        <span className="actions">
          <button className="quiet" onClick={() => change('PATCH', `/members/${member.id}`, {
            role: member.role === 'player' ? 'substitute' : 'player',
          })}>
            {member.role === 'player' ? 'Na rezerwę' : 'Do składu'}
          </button>
          {member.id !== team.captainId && (
            <>
              <button className="quiet" onClick={() => ask(`Przekazać opaskę kapitana graczowi ${member.nick}? Stracisz uprawnienia kapitana.`, 'PUT', '/captain', { userId: member.id })}>
                Zrób kapitanem
              </button>
              <button className="quiet danger" onClick={() => ask(`Usunąć gracza ${member.nick} z drużyny?`, 'DELETE', `/members/${member.id}`)}>
                Usuń
              </button>
            </>
          )}
        </span>
      )}
    </>
  );

  return (
    <>
      <div className="hero"><div className="row">
        <Avatar src={team.logoUrl} name={team.tag} size="large" />
        <div className="nick">
          <p className="kicker">Drużyna · {team.tag}</p>
          <h1>{team.name}</h1>
        </div>
      </div></div>
      {error && <p className="error" role="alert">{error}</p>}
      {roster('player', 'Skład', MAX_PLAYERS)}
      {roster('substitute', 'Rezerwowi', MAX_SUBSTITUTES)}
      <TeamStatsSection teamId={team.id} />
      {team.tournaments.length > 0 && (
        <section>
          <h2>Turnieje</h2>
          <ul className="list">
            {team.tournaments.map((tournament) => (
              <li key={tournament.slug}>
                <Link to={`/turnieje/${tournament.slug}`} className="row wrap">
                  <strong className="nick">{tournament.name}</strong>
                  <span className="muted end">{formatDate(tournament.startsAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {isCaptain && (
        <>
          <section>
            <h2>Zaproś graczy</h2>
            <p className="muted">Każdy, kto ma ten link, może dołączyć do drużyny.</p>
            <div className="row wrap">
              <CopyLink label="Link z zaproszeniem" url={inviteUrl} />
              <button className="quiet" onClick={() => ask('Utworzyć nowy link? Stary przestanie działać.', 'POST', '/invite')}>Nowy link</button>
            </div>
          </section>
          <section>
            <h2>Ustawienia</h2>
            <TeamForm key={`${team.name}/${team.tag}`} team={team} onSaved={(saved) => { setTeam(saved); void refresh(); }} />
            <label className="card">
              Logo (PNG, JPG lub WebP, do 512 KB)
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={uploadLogo} />
            </label>
            <button className="quiet danger" onClick={remove}>Usuń drużynę</button>
          </section>
        </>
      )}
      {user?.isAdmin && !isCaptain && (
        <details className="report">
          <summary>Administracja: popraw drużynę</summary>
          <TeamForm key={`${team.name}/${team.tag}`} team={team} asAdmin onSaved={setTeam} />
          {team.logoUrl && <button className="quiet danger" onClick={removeLogo}>Usuń logo</button>}
        </details>
      )}
      {!isMember && !user?.isAdmin && (
        <ReportForm key={team.id} path={path} label="Zgłoś drużynę administratorowi strony" hint="Co jest nie tak? Np. obraźliwa nazwa lub logo albo oszust w składzie: napisz, kto." />
      )}
      {isMember && !isCaptain && (
        <button className="quiet danger" onClick={() => ask(`Opuścić drużynę ${team.name}?`, 'DELETE', `/members/${user!.id}`)}>
          Opuść drużynę
        </button>
      )}
    </>
  );
}

/** Suma z zakończonych turniejowych meczów na serwerze CS2; bez nich sekcji nie ma. */
function TeamStatsSection({ teamId }: { teamId: number }) {
  const { stats } = useStats<TeamStats>(`/teams/${teamId}/stats`);
  if (!stats || stats.maps.length === 0) return null;
  return (
    <section>
      <h2>Statystyki</h2>
      <p className="muted">Mecze turniejowe rozegrane na serwerze CS2, także graczy, którzy odeszli już z drużyny.</p>
      <StatsTable players={stats.players} label="Statystyki graczy drużyny" />
      <h3>Mapy</h3>
      <ul className="map-tiles">
        {stats.maps.map(({ map, won, lost }) => (
          <li key={map} className="tile"><strong>{map}</strong><span>Wygrane {won}, przegrane {lost}</span></li>
        ))}
      </ul>
    </section>
  );
}
