import { roundName } from '../../src/shared/play.ts';
import type { MatchView, StageView } from '../../src/shared/play.ts';
import type { Tournament } from '../../src/shared/tournament.ts';
import { MatchCard } from './MatchCard.tsx';
import type { Change } from './MatchCard.tsx';

export interface PlayProps {
  tournament: Tournament;
  busy: boolean;
  change: Change;
}

const STATUS = { active: 'Gra dalej', advanced: 'Awans', eliminated: 'Odpada' };

export const teamNames = (tournament: Tournament) => {
  const names = new Map(tournament.registrations.map((entry) => [entry.id, entry.team.name]));
  return (team: number | null) => (team === null ? 'Do ustalenia' : names.get(team) ?? 'Nieznana drużyna');
};

export function PlaySection({ tournament, busy, change }: PlayProps) {
  const nameOf = teamNames(tournament);
  const card = (stage: StageView, match: MatchView, open = false) => (
    <MatchCard key={`${stage.position}/${match.key}/${match.teamA}/${match.teamB}`} stage={stage.position} match={match} nameOf={nameOf}
      canManage={tournament.canManage} busy={busy} change={change} open={open} />
  );
  const mine = tournament.play.flatMap((stage) => stage.matches
    .filter((match) => match.mySide && (match.status === 'ready' || match.status === 'live'))
    .map((match) => card(stage, match, true)));

  const matchesByRound = (stage: StageView) => {
    const matches = stage.matches.filter((match) => match.key !== 'third');
    const rounds = Math.max(0, ...matches.map((match) => match.round));
    return Array.from({ length: rounds }, (_, i) => ({
      name: roundName(stage.format, i + 1, rounds),
      matches: matches.filter((match) => match.round === i + 1),
    }));
  };

  return (
    <>
      {tournament.status === 'finished' && <Podium tournament={tournament} />}
      {mine.length > 0 && !tournament.canManage && (
        <section><h2>Twoje mecze</h2><div className="matches">{mine}</div></section>
      )}
      {tournament.play.toReversed().map((stage) => (stage.format === 'swiss' ? (
        <section key={stage.position}>
          <h2>Swiss</h2>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Drużyna</th><th className="num">Bilans</th><th className="num">Buchholz</th><th>Status</th></tr></thead>
              <tbody>
                {stage.standings.map((row) => (
                  <tr key={row.team}>
                    <td>{nameOf(row.team)}</td>
                    <td className="num">{row.wins}:{row.losses}</td>
                    <td className="num">{row.buchholz}</td>
                    <td className="muted">{STATUS[row.status]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {stage.matches.length === 0 && <p className="muted">Organizator układa pierwszą rundę.</p>}
          {matchesByRound(stage).toReversed().map((round) => (
            <div key={round.name}>
              <h3>{round.name}</h3>
              <div className="matches">{round.matches.map((match) => card(stage, match))}</div>
            </div>
          ))}
        </section>
      ) : (
        <section key={stage.position}>
          <h2>{stage.position > 1 ? 'Playoffy' : 'Drabinka'}</h2>
          <div className="bracket">
            {matchesByRound(stage).map((round) => (
              <div key={round.name}>
                <h3>{round.name}</h3>
                <div className="column">{round.matches.map((match) => card(stage, match))}</div>
              </div>
            ))}
          </div>
          {stage.matches.filter((match) => match.key === 'third').map((match) => (
            <div key="third"><h3>Mecz o 3. miejsce</h3><div className="matches">{card(stage, match)}</div></div>
          ))}
        </section>
      )))}
    </>
  );
}

function Podium({ tournament }: { tournament: Tournament }) {
  const nameOf = teamNames(tournament);
  const last = tournament.play.at(-1);
  if (!last) return null;
  if (last.format === 'swiss') {
    const advanced = last.standings.filter((row) => row.status === 'advanced');
    return <section><h2>Awansowali</h2><ol>{advanced.map((row) => <li key={row.team}>{nameOf(row.team)}</li>)}</ol></section>;
  }
  const third = last.matches.find((match) => match.key === 'third');
  const final = last.matches.filter((match) => match.key !== 'third').at(-1)!;
  const second = final.winner === final.teamA ? final.teamB : final.teamA;
  return (
    <section>
      <h2>Wyniki turnieju</h2>
      <ol>
        <li><strong>{nameOf(final.winner)}</strong></li>
        <li>{nameOf(second)}</li>
        {third && <li>{nameOf(third.winner)}</li>}
      </ol>
    </section>
  );
}
