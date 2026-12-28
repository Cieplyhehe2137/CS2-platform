import { bracketRoundName, groupBracketMatchName, groupName, playOrder, roundName } from '../../src/shared/play.ts';
import type { MatchView, StageView } from '../../src/shared/play.ts';
import type { StageConfig, Tournament } from '../../src/shared/tournament.ts';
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

/** Od najwcześniejszych rund. */
export function byRound(a: StageMatch, b: StageMatch): number {
  return a.stage.position - b.stage.position || playOrder(a.match) - playOrder(b.match);
}

/** Z terminem najpierw, od najwcześniejszego; reszta w kolejności rund. */
export function bySchedule(a: StageMatch, b: StageMatch): number {
  const time = ({ match }: StageMatch) => (match.scheduledAt ? Date.parse(match.scheduledAt) : Infinity);
  const [first, second] = [time(a), time(b)];
  if (first !== second) return first < second ? -1 : 1;
  return byRound(a, b) || a.match.position - b.match.position;
}

export function roundsOf(stage: StageView) {
  const matches = stage.matches.filter((match) => match.key !== THIRD_PLACE);
  const count = Math.max(0, ...matches.map((match) => match.round));
  return Array.from({ length: count }, (_, i) => ({
    name: roundName(stage.format, i + 1, count),
    matches: matches.filter((match) => match.round === i + 1),
  }));
}

/** Jedna grupa z drabinką to po prostu kwalifikacje. */
function kindOf(stage: StageConfig): string {
  if (stage.format === 'swiss') return 'Swiss';
  if (stage.format === 'group_brackets' && stage.groups === 1) return 'Kwalifikacje';
  return stage.format === 'groups' || stage.format === 'group_brackets' ? 'Grupy' : 'Playoffy';
}

/** Numer fazy dodajemy tylko, gdy turniej ma dwie takie same, np. dwa etapy Swiss. */
export function stageName({ stages }: Tournament, { position }: StageView): string {
  const name = kindOf(stages[position - 1]!);
  return stages.filter((stage) => kindOf(stage) === name).length > 1 ? `${name}, faza ${position}` : name;
}

const nameInGroup = ({ stage, match }: StageMatch) =>
  groupBracketMatchName(match, stage.matches.filter((other) => other.group === match.group));

function labelOf(tournament: Tournament, { stage, match }: StageMatch): string {
  if (match.key === THIRD_PLACE) return 'Mecz o 3. miejsce';
  if (stage.format === 'swiss') return `${stageName(tournament, stage)}, runda ${match.round}`;
  if (stage.format === 'groups') {
    const isSingle = stage.matches.every((other) => other.group === match.group);
    const repeated = stageName(tournament, stage) !== 'Grupy';
    return `${repeated ? `Faza ${stage.position}, ` : ''}${isSingle ? '' : `${groupName(match.group!)}, `}kolejka ${match.round}`;
  }
  if (stage.format === 'group_brackets') {
    const isSingle = stage.matches.every((other) => other.group === match.group);
    const name = stageName(tournament, stage);
    const before = isSingle ? [name] : [...(name === 'Grupy' ? [] : [`Faza ${stage.position}`]), groupName(match.group!)];
    return [...before, nameInGroup({ stage, match }).toLowerCase()].join(', ');
  }
  if (match.bracket === 'final') return 'Wielki finał';
  if (match.bracket) {
    const part = match.bracket === 'upper' ? 'wygranych' : 'przegranych';
    const count = Math.max(...stage.matches.filter((other) => other.bracket === match.bracket).map((other) => other.round));
    return match.round === count ? `Finał drabinki ${part}` : `Drabinka ${part}, ${bracketRoundName(match.round, count).toLowerCase()}`;
  }
  const rounds = roundsOf(stage);
  return { Finał: 'Finał', Półfinały: 'Półfinał', Ćwierćfinały: 'Ćwierćfinał' }[rounds[match.round - 1]!.name]
    ?? rounds[match.round - 1]!.name;
}

/** Nazwa kolejki lub rundy, wspólna dla meczów, które gra się razem. */
export function roundLabel(tournament: Tournament, entry: StageMatch): string {
  if (entry.stage.format === 'groups') return `${stageName(tournament, entry.stage)}, kolejka ${entry.match.round}`;
  if (entry.stage.format === 'group_brackets') return `${stageName(tournament, entry.stage)}, ${nameInGroup(entry).toLowerCase()}`;
  return labelOf(tournament, entry);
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
            label={labels ? labelOf(tournament, entry) : undefined} nameOf={nameOf} busy={busy} change={change} open={open} />
        );
      })}
    </div>
  );
}
