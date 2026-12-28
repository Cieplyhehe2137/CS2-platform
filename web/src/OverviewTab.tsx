import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { groupName } from '../../src/shared/play.ts';
import { CHECK_IN_MINUTES } from '../../src/shared/tournament.ts';
import type { RegistrationStatus, Tournament } from '../../src/shared/tournament.ts';
import { describeStage, formatDate } from './format.ts';
import { LoginBox } from './LoginBox.tsx';
import { allMatches, byRound, bySchedule, isOpen, MatchGrid, teamNames, THIRD_PLACE } from './play-helpers.tsx';
import type { PlayProps } from './play-helpers.tsx';
import { RichText } from './RichText.tsx';
import { Avatar, useSession } from './session.tsx';

const SHOWN = 3;
const STATUS: Record<RegistrationStatus, string> = {
  pending: 'Czeka na decyzję organizatora',
  accepted: 'Przyjęta',
  rejected: 'Odrzucona',
};

export function OverviewTab(props: PlayProps) {
  const { tournament } = props;
  const matches = allMatches(tournament);
  const mine = tournament.canManage ? [] : matches.filter((entry) => entry.match.involved && isOpen(entry)).sort(bySchedule).slice(0, SHOWN);
  const upcoming = matches.filter((entry) => isOpen(entry) && !mine.includes(entry)).sort((a, b) => Number(b.match.status === 'live') - Number(a.match.status === 'live') || bySchedule(a, b)).slice(0, SHOWN);
  const results = matches.filter((entry) => entry.match.status === 'finished').toReversed()
    .sort((a, b) => byRound(b, a)).slice(0, SHOWN);
  const hasMatches = matches.length > 0;
  const all = <Link to={`/turnieje/${tournament.slug}/mecze`}>Wszystkie mecze</Link>;

  return (
    <>
      {tournament.status === 'finished' && <Podium tournament={tournament} />}
      <Signup {...props} />
      {!hasMatches && <About tournament={tournament} />}
      {mine.length > 0 && <section><h2>Twoje mecze</h2><MatchGrid {...props} matches={mine} labels open /></section>}
      {upcoming.length > 0 && <section><h2>Najbliższe mecze</h2><MatchGrid {...props} matches={upcoming} labels /></section>}
      {results.length > 0 && <section><h2>Ostatnie wyniki</h2><MatchGrid {...props} matches={results} labels /></section>}
      {hasMatches && <p>{all}</p>}
      {hasMatches && <About tournament={tournament} />}
      {tournament.status === 'running' && matches.length === 0 && <p>Turniej wystartował. Organizator układa pierwszą rundę.</p>}
      <section>
        <h2>Informacje</h2>
        <dl className="facts">
          <dt>Start</dt><dd>{formatDate(tournament.startsAt)}</dd>
          {tournament.endsAt && <><dt>Planowany koniec</dt><dd>{formatDate(tournament.endsAt)}</dd></>}
          {tournament.finishedAt && <><dt>Zakończony</dt><dd>{formatDate(tournament.finishedAt)}</dd></>}
          {tournament.inviteOnly ? <><dt>Zapisy</dt><dd>Tylko na zaproszenie</dd></>
            : <><dt>Koniec zapisów</dt><dd>{formatDate(tournament.registrationEndsAt)}</dd></>}
          <dt>Format</dt><dd>{tournament.stages.map((stage, index) => (
            <div key={index}>{tournament.stages.length > 1 && `Faza ${index + 1}: `}{describeStage(stage)}</div>
          ))}</dd>
          {tournament.mapPool && <><dt>Pula map</dt><dd>{tournament.mapPool.join(', ')}</dd></>}
          <dt>Drużyny</dt><dd>{tournament.acceptedTeams} z {tournament.maxTeams}</dd>
          <dt>Organizator</dt><dd>{tournament.organizer}</dd>
          {tournament.coOrganizers.length > 0 && <><dt>Współorganizatorzy</dt><dd>{tournament.coOrganizers.map((entry) => entry.nick).join(', ')}</dd></>}
          {tournament.judges.length > 0 && <><dt>Sędziowie</dt><dd>{tournament.judges.map((judge) => judge.nick).join(', ')}</dd></>}
        </dl>
      </section>
    </>
  );
}

/** Przed meczami na górze, żeby zachęcić do zapisów, a potem pod nimi. */
function About({ tournament: { description, prizes } }: { tournament: Tournament }) {
  return (
    <>
      {description && <section><h2>O turnieju</h2><RichText text={description} /></section>}
      {prizes.length > 0 && (
        <section>
          <h2>Nagrody</h2>
          <dl className="facts">{prizes.map(({ name, prize }, index) => <Fragment key={index}><dt>{name}</dt><dd>{prize}</dd></Fragment>)}</dl>
        </section>
      )}
    </>
  );
}

function Podium({ tournament }: { tournament: Tournament }) {
  const nameOf = teamNames(tournament);
  const last = tournament.play.at(-1);
  if (!last) return null;
  const config = tournament.stages[last.position - 1]!;
  if (last.format === 'swiss' || (config.format === 'group_brackets' && config.advance > 1)) {
    const advanced = last.standings.filter((row) => row.status === 'advanced');
    return <section><h2>Awansowali</h2><ol>{advanced.map((row) => <li key={row.team}>{nameOf(row.team)}</li>)}</ol></section>;
  }
  if (last.format === 'groups' || last.format === 'group_brackets') {
    const groups = [...Map.groupBy(last.standings, (row) => row.group!)];
    const [single] = groups.length === 1 ? groups : [];
    if (single) return <Winners tournament={tournament} places={single[1].map((row) => row.team)} />;
    return (
      <section>
        <h2>Zwycięzcy grup</h2>
        <dl className="facts">{groups.map(([group, rows]) => <Fragment key={group}><dt>{groupName(group)}</dt><dd>{nameOf(rows[0]!.team)}</dd></Fragment>)}</dl>
      </section>
    );
  }
  const third = last.matches.find((match) => match.key === THIRD_PLACE);
  const final = last.matches.filter((match) => match.key !== THIRD_PLACE).at(-1)!;
  const second = final.winner === final.teamA ? final.teamB : final.teamA;
  // W Double Elimination trzeci jest przegrany z finału drabinki przegranych.
  const lower = last.matches.findLast((match) => match.bracket === 'lower');
  const thirdPlace = third ? [third.winner] : lower ? [lower.winner === lower.teamA ? lower.teamB : lower.teamA] : [];
  return <Winners tournament={tournament} places={[final.winner, second, ...thirdPlace]} />;
}

function Winners({ tournament, places: [first = null, second = null, third] }: { tournament: Tournament; places: (number | null)[] }) {
  const nameOf = teamNames(tournament);
  const champion = tournament.registrations.find((entry) => entry.id === first)?.team;
  return (
    <section className="podium">
      {champion && <Avatar src={champion.logoUrl} name={champion.tag} size="large" />}
      <div className="grow">
        <p>Zwycięzca turnieju</p>
        <p className="champion">{nameOf(first)}</p>
      </div>
      <p>2. miejsce: {nameOf(second)}{third !== undefined && <><br />3. miejsce: {nameOf(third)}</>}</p>
    </section>
  );
}

function Signup({ tournament, busy, change }: PlayProps) {
  const { user } = useSession();
  const mine = tournament.registrations.filter((entry) => entry.mine);
  const free = user?.teams.filter((team) => team.isCaptain && !mine.some((entry) => entry.team.id === team.id)) ?? [];
  if (tournament.status !== 'published' || (mine.length === 0 && !tournament.registrationOpen && !tournament.inviteOnly)) return null;

  return (
    <section>
      <h2>{mine.length > 0 ? 'Twoje zgłoszenie' : 'Zapisy'}</h2>
      {mine.length > 0 && (
        <ul className="list">
          {mine.map((entry) => (
            <li key={entry.id} className="row">
              <div className="nick grow">
                <strong>{entry.team.name}</strong>
                <div className="muted small">{STATUS[entry.status]}{entry.checkedIn && ', obecność potwierdzona'}</div>
              </div>
              {entry.status !== 'rejected' && (
                <span className="actions">
                  {entry.status === 'accepted' && tournament.checkInOpen && (
                    <button className={entry.checkedIn ? 'quiet' : ''} disabled={busy}
                      onClick={() => change('PUT', `/registrations/${entry.id}/check-in`, { checkedIn: !entry.checkedIn })}>
                      {entry.checkedIn ? 'Cofnij potwierdzenie' : 'Potwierdź obecność'}
                    </button>
                  )}
                  <button className="quiet" disabled={busy} onClick={() => change('PUT', `/registrations/${entry.id}/roster`)}>Pobierz obecny skład</button>
                  <button className="quiet danger" disabled={busy}
                    onClick={() => window.confirm(`Wypisać drużynę ${entry.team.name} z turnieju?`) && change('DELETE', `/registrations/${entry.id}`)}>
                    Wypisz
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {mine.some((entry) => entry.status !== 'rejected') && (
        <p className="muted">Skład w turnieju nie zmienia się sam. Po zmianach w drużynie pobierz go ponownie, najpóźniej przed startem.</p>
      )}
      {!tournament.checkInOpen && mine.some((entry) => entry.status === 'accepted') && (
        <p>Od {formatDate(new Date(Date.parse(tournament.startsAt) - CHECK_IN_MINUTES * 60_000).toISOString())} potwierdź tutaj, że drużyna będzie na starcie.</p>
      )}
      {tournament.inviteOnly && mine.length === 0 && <p className="muted">W tym turnieju grają tylko zaproszone drużyny. Kapitan przyjmuje zaproszenie linkiem od organizatora.</p>}
      {tournament.registrationOpen && (
        !user ? <><p>Zaloguj się, żeby zgłosić drużynę. Zapisy trwają do {formatDate(tournament.registrationEndsAt)}.</p><LoginBox /></>
          : free.length > 0 ? (
            <div className="row wrap">
              {free.map((team) => (
                <button key={team.id} disabled={busy} onClick={() => change('POST', '/registrations', { teamId: team.id })}>Zgłoś {team.name}</button>
              ))}
            </div>
          ) : mine.length === 0 && <p className="muted">Drużynę zgłasza jej kapitan. <Link to="/">Załóż własną</Link> albo poproś swojego kapitana.</p>
      )}
    </section>
  );
}
