import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { MatchResult } from '../../src/engine/match.ts';
import { isBracketConfig } from '../../src/shared/tournament.ts';
import type { BracketConfig, StageConfig } from '../../src/shared/tournament.ts';
import type { HistoryEntry, RoundProposalView } from '../../src/shared/play.ts';
import { api, messageOf } from './api.ts';
import { describeStage, formatDate } from './format.ts';
import { GroupSplit } from './GroupSplit.tsx';
import { MatchCard } from './MatchCard.tsx';
import type { Change } from './MatchCard.tsx';
import { OrganizerTools } from './OrganizerTools.tsx';
import { PairsEditor } from './PairsEditor.tsx';
import { teamNames } from './play-helpers.tsx';
import { RoundDates } from './RoundDates.tsx';
import { moved, SeedInput } from './SeedInput.tsx';
import type { PlayProps } from './play-helpers.tsx';

type NameOf = (team: number | null) => string;

export function OrganizerPlay({ tournament, busy, change }: PlayProps) {
  const nameOf = teamNames(tournament);
  const { proposal, nextSeeds, arrangement } = tournament;
  const judged = tournament.play.flatMap((stage) => stage.matches
    .filter((match) => match.canJudge)
    .map((match) => ({ stage: stage.position, match })));
  const calls = judged.filter(({ match }) => match.room.call);
  const reported = judged.filter(({ match }) => match.report && !match.room.call)
    .sort((a, b) => Number(b.match.report!.disputed) - Number(a.match.report!.disputed));
  const teams = tournament.registrations.filter((entry) => entry.status === 'accepted');

  return (
    <section>
      <h2>{tournament.canManage ? 'Panel organizatora' : 'Panel sędziego'}</h2>
      {tournament.servers.length > 0 && <p><Link to="/komendy">Ściąga: komendy sędziego na serwerze CS2</Link></p>}
      {calls.length > 0 && (
        <>
          <h3>Wezwania</h3>
          <div className="matches">
            {calls.map(({ stage, match }) => (
              <MatchCard key={`${stage}/${match.key}`} stage={stage} match={match} nameOf={nameOf} busy={busy} change={change} open />
            ))}
          </div>
        </>
      )}
      {proposal && (
        <RoundEditor key={JSON.stringify(proposal)} proposal={proposal} standings={tournament.play.at(-1)!.standings}
          nameOf={nameOf} busy={busy} change={change} />
      )}
      {nextSeeds && <NextStageEditor key={nextSeeds.join()} seeds={nextSeeds} tournament={tournament} busy={busy} change={change} />}
      {reported.length > 0 && (
        <>
          <h3>Zgłoszone wyniki</h3>
          <div className="matches">
            {reported.map(({ stage, match }) => (
              <MatchCard key={`${stage}/${match.key}/${match.report!.id}`} stage={stage} match={match} nameOf={nameOf} busy={busy} change={change} open={match.report!.disputed} />
            ))}
          </div>
        </>
      )}
      {!proposal && !nextSeeds && reported.length === 0 && calls.length === 0 && (
        <p className="muted">Nic nie czeka na Twoją decyzję. Wyniki i terminy zmienisz po kliknięciu meczu.</p>
      )}
      {arrangement && (
        <PairsEditor key={JSON.stringify(arrangement)} arrangement={arrangement} tournament={tournament} busy={busy} change={change} />
      )}
      {tournament.canManage && <RoundDates tournament={tournament} busy={busy} change={change} />}
      {tournament.canManage && <OrganizerTools tournament={tournament} busy={busy} change={change} />}
      {tournament.canManage && <details>
        <summary>Wycofanie drużyny</summary>
        <p className="muted">Wycofana drużyna przegrywa nierozegrane mecze walkowerem. Rozegrane zostają bez zmian.</p>
        <ul className="list">
          {teams.map((entry) => (
            <li key={entry.id} className="row">
              <span className="nick grow">{entry.team.name}</span>
              <button className={entry.withdrawn ? 'quiet' : 'quiet danger'} disabled={busy}
                onClick={() => window.confirm(entry.withdrawn ? `Przywrócić drużynę ${entry.team.name}?` : `Wycofać drużynę ${entry.team.name}?`)
                  && change('PUT', `/registrations/${entry.id}/withdrawal`, { withdrawn: !entry.withdrawn })}>
                {entry.withdrawn ? 'Przywróć' : 'Wycofaj'}
              </button>
            </li>
          ))}
        </ul>
      </details>}
      <History tournament={tournament} />
    </section>
  );
}

function RoundEditor({ proposal, standings, nameOf, busy, change }: {
  proposal: RoundProposalView;
  standings: { team: number; wins: number; losses: number }[];
  nameOf: NameOf;
  busy: boolean;
  change: Change;
}) {
  const [pairs, setPairs] = useState(proposal.pairs);
  const [picked, setPicked] = useState<number | null>(null);
  const [time, setTime] = useState('');
  const record = (team: number) => {
    const row = standings.find((entry) => entry.team === team)!;
    return `${row.wins}:${row.losses}`;
  };
  const pick = (team: number) => {
    if (picked === null || picked === team) return setPicked(picked === team ? null : team);
    const swap = (entry: number) => (entry === picked ? team : entry === team ? picked : entry);
    setPairs(pairs.map(([a, b]) => [swap(a), swap(b)]));
    setPicked(null);
  };
  const button = (team: number) => (
    <button className="quiet" aria-pressed={picked === team} onClick={() => pick(team)}
      disabled={picked !== null && record(picked) !== record(team)}>
      {nameOf(team)}
    </button>
  );
  return (
    <div className="card">
      <strong>Pary rundy {proposal.round}</strong>
      <p className="muted small">Kliknij dwie drużyny z tym samym bilansem, żeby zamienić je miejscami.</p>
      {proposal.rematches.length > 0 && (
        <p>Nie dało się uniknąć powtórki: {proposal.rematches.map(([a, b]) => `${nameOf(a)} - ${nameOf(b)}`).join(', ')}.</p>
      )}
      <div>
        {pairs.map(([a, b], index) => (
          <div className="pair" key={index}><span className="muted small">{record(a)}</span>{button(a)} - {button(b)}</div>
        ))}
      </div>
      <label>Termin całej rundy (opcjonalnie)<input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} /></label>
      <button disabled={busy} onClick={() => change('POST', '/rounds', { pairs, scheduledAt: time ? new Date(time).toISOString() : null })}>
        Zatwierdź i opublikuj rundę
      </button>
    </div>
  );
}

function NextStageEditor({ seeds, tournament, busy, change }: PlayProps & { seeds: number[] }) {
  const nameOf = teamNames(tournament);
  const position = tournament.play.length + 1;
  const next = tournament.stages[position - 1]!;
  const source = tournament.stages[position - 2] as Exclude<StageConfig, BracketConfig>;
  const goal = isBracketConfig(next) ? 'playoffy' : `fazę ${position}`;
  const [order, setOrder] = useState(seeds);
  const move = (from: number, to: number) => setOrder(moved(order, from, to));
  return (
    <div className="card">
      <strong>{isBracketConfig(next) ? 'Rozstawienie playoffów' : `Rozstawienie fazy ${position}: ${describeStage(next)}`}</strong>
      <p className="muted small">
        {next.joining ? `Pierwsze ${next.joining} zaczynają turniej od tej fazy. Dalej: ` : ''}
        {source.format === 'swiss' ? 'Kolejność wynika z tabeli Swiss.' : source.groups === 1 ? 'Kolejność wynika z zajętych miejsc.'
          : 'Najpierw zwycięzcy grup. Drużyny z jednej grupy trafiają na siebie jak najpóźniej.'}
        {isBracketConfig(next) && ' Numer 1 zaczyna z najniżej rozstawionym.'}
        {next.format === 'swiss' && ` W pierwszej rundzie numer 1 zagra z numerem ${order.length / 2 + 1}.`}
      </p>
      <ol>
        {order.map((team, index) => (
          <li key={team} className="pair">
            <SeedInput index={index} count={order.length} name={nameOf(team)} disabled={busy} onMove={(to) => move(index, to)} />
            <button className="quiet" aria-label={`${nameOf(team)}: wyżej`} disabled={index === 0} onClick={() => move(index, index - 1)}>↑</button>
            <button className="quiet" aria-label={`${nameOf(team)}: niżej`} disabled={index === order.length - 1} onClick={() => move(index, index + 1)}>↓</button>
            {nameOf(team)}
          </li>
        ))}
      </ol>
      {(next.format === 'groups' || next.format === 'group_brackets') && next.groups > 1 && <GroupSplit names={order.map(nameOf)} groups={next.groups} />}
      <button disabled={busy} onClick={() => change('POST', '/next-stage', { registrationIds: order })}>Rozpocznij {goal}</button>
    </div>
  );
}

const ACTIONS: Record<string, string> = {
  start: 'Start turnieju',
  publish_round: 'Opublikowanie rundy',
  start_stage: 'Start następnej fazy',
  // Wpisy sprzed turniejów z trzema fazami.
  start_playoffs: 'Start playoffów',
  change_pairs: 'Zmiana par',
  date_set: 'Termin meczu',
  date_agreed: 'Termin uzgodniony przez kapitanów',
  dates_set: 'Termin kolejki',
  report: 'Zgłoszenie wyniku',
  confirm: 'Potwierdzenie wyniku',
  dispute: 'Spór',
  result: 'Decyzja o wyniku',
  roster_change: 'Zmiana składu',
  match_start: 'Start meczu, obie drużyny gotowe',
  call_judge: 'Wezwanie sędziego',
  call_done: 'Zamknięte wezwanie',
  organizer_add: 'Nowy współorganizator',
  organizer_remove: 'Odebranie roli współorganizatora',
  judge_add: 'Nowy sędzia',
  judge_remove: 'Odebranie roli sędziego',
  reset: 'Reset meczu',
  veto: 'Veto za kapitana',
  veto_undo: 'Cofnięcie veta',
  withdraw: 'Wycofanie drużyny',
  restore: 'Przywrócenie drużyny',
  server_load: 'Wczytanie meczu na serwer',
  server_start: 'Wymuszony start na serwerze',
  server_pause: 'Zatrzymanie meczu',
  server_unpause: 'Wznowienie meczu',
  server_restore: 'Cofnięcie rundy',
  server_say: 'Wiadomość na czat gry',
  server_end: 'Zakończenie na serwerze',
  auto_start: 'Start meczu',
  auto_result: 'Wynik meczu',
};

const describe = (result: MatchResult | null | undefined, teams: string[]) =>
  !result ? '' : result.kind === 'walkover'
    ? `walkower dla ${teams[result.winner === 'A' ? 0 : 1]}`
    : result.maps.map((map) => `${map.map} ${map.a}:${map.b}`).join(', ');

function History({ tournament }: { tournament: PlayProps['tournament'] }) {
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    api<HistoryEntry[]>('GET', `/tournaments/${tournament.slug}/history`).then(
      (found) => { setEntries(found); setError(''); },
      (cause) => setError(messageOf(cause)),
    );
  }, [open, tournament]);
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Historia zmian</summary>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="list small">
        {entries.map(({ id, actor, action, details, createdAt }) => {
          const teams = details.teams ?? [];
          const change = [describe(details.before, teams), describe(details.after, teams)].filter(Boolean).join(' → ');
          return (
            <li key={id}>
              <span className="muted">{formatDate(createdAt)}, {actor}</span><br />
              {[ACTIONS[action] ?? action, (tournament.stages.length > 2 || action === 'start_stage') && details.stage && `faza ${details.stage}`, details.round && `runda ${details.round}`, teams.join(' - '), details.players?.join(' → '), change,
                details.scheduledAt === null ? 'usunięty' : details.scheduledAt && formatDate(details.scheduledAt), details.note]
                .filter(Boolean).join(', ')}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
