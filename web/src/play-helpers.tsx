import { groupName, roundName } from '../../src/shared/play.ts';
import type { MatchView, StageView } from '../../src/shared/play.ts';
import type { Tournament } from '../../src/shared/tournament.ts';
import { MatchCard } from './MatchCard.tsx';
import type { Change } from './MatchCard.tsx';

export const THIRD_PLACE = 'third';

export interface PlayProps {
  tournament: Tournament;
  busy: boolean;
  change: Change;
}

export interface StageMatch {
  stage: StageView;
  match: MatchView;
}

export function teamNames(tournament: Tournament) {
  const names = new Map(tournament.registrations.map((entry) => [entry.id, entry.team.name]));
  return (team: number | null) => (team === null ? 'Do ustalenia' : names.get(team) ?? 'Nieznana drużyna');
}

export const allMatches = (tournament: Tournament): StageMatch[] =>
  tournament.play.flatMap((stage) => stage.matches.map((match) => ({ stage, match })));

export const isOpen = ({ match }: StageMatch) => match.status === 'ready' || match.status === 'live';

/** Z terminem najpierw, od najwcześniejszego; reszta w kolejności rund. */
export function bySchedule(a: StageMatch, b: StageMatch): number {
  const time = ({ match }: StageMatch) => (match.scheduledAt ? Date.parse(match.scheduledAt) : Infinity);
  const [first, second] = [time(a), time(b)];
  if (first !== second) return first < second ? -1 : 1;
  return a.stage.position - b.stage.position || a.match.round - b.match.round || a.match.position - b.match.position;
}

export function roundsOf(stage: StageView) {
  const matches = stage.matches.filter((match) => match.key !== THIRD_PLACE);
  const count = Math.max(0, ...matches.map((match) => match.round));
  return Array.from({ length: count }, (_, i) => ({
    name: roundName(stage.format, i + 1, count),
    matches: matches.filter((match) => match.round === i + 1),
  }));
}

function labelOf({ stage, match }: StageMatch): string {
  if (match.key === THIRD_PLACE) return 'Mecz o 3. miejsce';
  if (stage.format === 'swiss') return `Swiss, runda ${match.round}`;
  if (stage.format === 'groups') {
    const isSingle = stage.matches.every((other) => other.group === match.group);
    return `${isSingle ? '' : `${groupName(match.group!)}, `}kolejka ${match.round}`;
  }
  const rounds = roundsOf(stage);
  return { Finał: 'Finał', Półfinały: 'Półfinał', Ćwierćfinały: 'Ćwierćfinał' }[rounds[match.round - 1]!.name]
    ?? rounds[match.round - 1]!.name;
}

export function MatchGrid({ tournament, busy, change, matches, labels = false, open = false }: PlayProps & {
  matches: StageMatch[];
  /** Podpisuje karty rundą, gdy lista miesza różne rundy. */
  labels?: boolean;
  open?: boolean;
}) {
  const nameOf = teamNames(tournament);
  return (
    <div className="matches">
      {matches.map((entry) => {
        const { stage, match } = entry;
        return (
          <MatchCard key={`${stage.position}/${match.key}/${match.teamA}/${match.teamB}`} stage={stage.position} match={match}
            label={labels ? labelOf(entry) : undefined} nameOf={nameOf} busy={busy} change={change} open={open} />
        );
      })}
    </div>
  );
}
