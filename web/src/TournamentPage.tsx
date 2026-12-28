import { useMemo, useState } from 'react';
import { Link, Navigate, NavLink, useNavigate, useParams } from 'react-router-dom';
import { isBracketConfig } from '../../src/shared/tournament.ts';
import type { Tournament } from '../../src/shared/tournament.ts';
import { BracketTab } from './BracketTab.tsx';
import { formatDate, statusLabel } from './format.ts';
import { GroupsTab } from './GroupsTab.tsx';
import { MatchesTab } from './MatchesTab.tsx';
import { StreamLink } from './MatchRoom.tsx';
import { OrganizerPlay } from './OrganizerPlay.tsx';
import { OrganizerSignup } from './OrganizerSignup.tsx';
import { OverviewTab } from './OverviewTab.tsx';
import { ServersContext } from './ServerPanel.tsx';
import { TeamsContext } from './MatchCard.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { ReportForm } from './ReportForm.tsx';
import { RichText } from './RichText.tsx';
import { Avatar, useSession } from './session.tsx';
import { StatsTab } from './StatsTab.tsx';
import { SwissTab } from './SwissTab.tsx';
import { TeamsTab } from './TeamsTab.tsx';
import { TournamentForm } from './TournamentForm.tsx';
import { useTitle } from './useTitle.ts';
import { useTournament } from './useTournament.ts';

export function NewTournamentPage() {
  const { user } = useSession();
  const navigate = useNavigate();
  useTitle('Nowy turniej');
  if (!user?.isOrganizer) return <p>Turnieje mogą tworzyć tylko organizatorzy. {user && <Link to="/konto">Poproś o tę rolę</Link>}</p>;
  return (
    <>
      <h1>Nowy turniej</h1>
      <p className="muted">Najpierw powstanie szkic, który widzisz tylko Ty.</p>
      <TournamentForm onSaved={({ slug }) => navigate(`/turnieje/${slug}/panel`)} />
    </>
  );
}

/** Ile spraw czeka na organizatora. */
function decisions(tournament: Tournament): number {
  if (tournament.status === 'draft' || tournament.status === 'published') {
    // Zgłoszenia przyjmuje tylko organizator, a sędzia ma pracę dopiero po starcie.
    return !tournament.canManage ? 0 : tournament.registrations.filter((entry) => entry.status === 'pending').length;
  }
  const urgent = tournament.play.flatMap((stage) => stage.matches).filter((match) => match.canJudge && (match.report?.disputed || match.room.call)).length;
  return urgent + (tournament.proposal ? 1 : 0) + (tournament.nextSeeds ? 1 : 0);
}

function Announcements({ entries }: { entries: Tournament['announcements'] }) {
  const [latest, ...older] = entries;
  if (!latest) return null;
  const show = ({ id, text, createdAt }: typeof latest) => (
    <div key={id}><span className="small">{formatDate(createdAt)}</span><div className="rules">{text}</div></div>
  );
  return (
    <aside className="notice" aria-label="Ogłoszenia organizatora">
      {show(latest)}
      {older.length > 0 && <details><summary>Starsze ogłoszenia ({older.length})</summary>{older.map(show)}</details>}
    </aside>
  );
}

/** Ukrywanie turnieju przez administratora strony. */
function Visibility({ tournament: { hiddenReason }, busy, change }: PlayProps) {
  const [reason, setReason] = useState('');
  return (
    <details className="report">
      <summary>Administracja: {hiddenReason === null ? 'ukryj turniej' : 'turniej jest ukryty'}</summary>
      {hiddenReason !== null ? <button disabled={busy} onClick={() => change('PUT', '/hidden', { reason: null })}>Pokaż turniej wszystkim</button> : (
        <form className="card" onSubmit={(e) => { e.preventDefault(); void change('PUT', '/hidden', { reason }); }}>
          <label>Powód (zobaczą go organizatorzy). Turniej zniknie dla wszystkich innych, także grających drużyn.
            <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} required />
          </label>
          <button className="quiet danger" disabled={busy}>Ukryj turniej</button>
        </form>
      )}
    </details>
  );
}

/** Np. turniej testowy nie powinien dawać punktów. */
function Ranked({ tournament: { ranked }, busy, change }: PlayProps) {
  return (
    <details className="report">
      <summary>Administracja: {ranked ? 'liczy się do rankingu' : 'poza rankingiem'}</summary>
      <button className="quiet" disabled={busy} onClick={() => change('PUT', '/ranked', { ranked: !ranked })}>
        {ranked ? 'Wyłącz z rankingu' : 'Licz do rankingu'}
      </button>
    </details>
  );
}

function groupsTabName({ stages }: Tournament): string {
  const kinds = stages.flatMap((stage) => (stage.format === 'groups' || stage.format === 'group_brackets'
    ? [stage.groups > 1 ? 'Grupy' : stage.format === 'groups' ? 'Tabela' : 'Kwalifikacje'] : []));
  return new Set(kinds).size === 1 ? kinds[0]! : 'Grupy';
}

export function TournamentPage() {
  const { slug = '', tab = '' } = useParams();
  const { user } = useSession();
  const { tournament, error, busy, change, setTournament, setError, path } = useTournament(slug, user?.id);
  useTitle(tournament?.name);
  const teams = useMemo(() => new Map(tournament?.registrations.map((entry) => [entry.id, entry.team])), [tournament]);

  if (!tournament) return error ? <p className="error" role="alert">{error}</p> : <p className="muted">Wczytuję…</p>;

  const started = tournament.status === 'running' || tournament.status === 'finished';
  const has = (format: string) => tournament.play.some((stage) => stage.format === format);
  const props = { tournament, busy, change };
  const accepted = tournament.registrations.filter((entry) => entry.status === 'accepted');
  const waiting = tournament.canJudge ? decisions(tournament) : 0;
  const tabs = [
    { id: '', name: 'Przegląd', show: true, view: <OverviewTab {...props} /> },
    { id: 'drabinka', name: 'Drabinka', show: started && tournament.stages.some(isBracketConfig), view: <BracketTab {...props} /> },
    {
      id: 'grupy', show: has('groups') || has('group_brackets'), view: <GroupsTab {...props} />,
      name: groupsTabName(tournament),
    },
    { id: 'tabela', name: 'Tabela Swiss', show: has('swiss'), view: <SwissTab {...props} /> },
    { id: 'mecze', name: 'Mecze', show: started, view: <MatchesTab {...props} /> },
    {
      id: 'statystyki', name: 'Statystyki', view: <StatsTab tournament={tournament} />,
      show: tournament.play.some((stage) => stage.matches.some((match) => match.status === 'finished' && match.hasStats)),
    },
    { id: 'druzyny', name: 'Drużyny', show: true, view: <TeamsTab tournament={tournament} /> },
    {
      id: 'regulamin', name: 'Regulamin', show: tournament.rules !== '',
      view: <section><h2>Regulamin</h2><RichText text={tournament.rules} /></section>,
    },
    {
      id: 'panel', name: 'Panel', show: tournament.canManage || (tournament.canJudge && started),
      view: started ? <OrganizerPlay {...props} />
        : <OrganizerSignup {...props} path={path} setTournament={setTournament} setError={setError} />,
    },
  ].filter((entry) => entry.show);
  const current = tabs.find((entry) => entry.id === tab);
  const base = `/turnieje/${tournament.slug}`;
  if (!current) return <Navigate to={base} replace />;

  return (
    <TeamsContext value={teams}><ServersContext value={tournament.servers}>
      {tournament.imageUrl && <img className="banner" src={tournament.imageUrl} alt="" />}
      <div className="hero with-lineup">
        <div className="hero-text">
        <p className="kicker">Turniej CS2</p>
        <h1>{tournament.name}</h1>
        <span className={`badge ${tournament.status}`}>{statusLabel(tournament)}</span>
        <div className="meta-chips">
          <span>Start: <strong>{formatDate(tournament.startsAt)}</strong></span>
          {tournament.finishedAt ? <span>Zakończony: <strong>{formatDate(tournament.finishedAt)}</strong></span>
            : tournament.endsAt && <span>Koniec: <strong>{formatDate(tournament.endsAt)}</strong></span>}
          <span>Drużyny: <strong>{tournament.acceptedTeams} z {tournament.maxTeams}</strong></span>
          <span>Organizator: <strong>{tournament.organizer}</strong></span>
          {!tournament.ranked && <span>Poza rankingiem</span>}
        </div>
        {tournament.streamUrl && <StreamLink url={tournament.streamUrl} />}
        </div>
        <div className={accepted.length > 16 ? 'lineup dense' : 'lineup'}>
          {accepted.map(({ id, team }) => (
            <Link key={id} to={`/druzyny/${team.id}`} title={team.name} aria-label={team.name}><Avatar src={team.logoUrl} name={team.tag} /></Link>
          ))}
        </div>
      </div>
      <nav className="tabs" aria-label="Turniej">
        {tabs.map(({ id, name }) => (
          <NavLink key={id} to={id ? `${base}/${id}` : base} end preventScrollReset>
            {name}{id === 'panel' && waiting > 0 && <span className="count" aria-label={`, do decyzji: ${waiting}`}>{waiting}</span>}
          </NavLink>
        ))}
      </nav>
      {error && <p className="error" role="alert">{error}</p>}
      {tournament.hiddenReason !== null && (
        <p className="notice" role="status"><strong>Administrator ukrył ten turniej.</strong> Widzą go tylko organizatorzy i administrator. Powód: {tournament.hiddenReason}</p>
      )}
      <Announcements entries={tournament.announcements} />
      {current.id === '' && waiting > 0 && (
        <p><Link to={`${base}/panel`}>Sprawy czekające na Twoją decyzję: {waiting}</Link></p>
      )}
      {current.view}
      {user?.isAdmin && tournament.status !== 'draft' && <><Ranked {...props} /><Visibility key={tournament.hiddenReason} {...props} /></>}
      {current.id === '' && !tournament.canManage && !user?.isAdmin && (
        <ReportForm key={slug} path={path} label="Zgłoś turniej administratorowi strony" hint="Co jest nie tak? Np. oszustwo z nagrodami albo obraźliwe treści. Spory o wynik rozstrzyga organizator." />
      )}
    </ServersContext></TeamsContext>
  );
}
