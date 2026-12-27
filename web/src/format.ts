import type { StageConfig, TournamentSummary } from '../../src/shared/tournament.ts';

const dateTime = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const formatDay = (iso: string) => day.format(new Date(iso));
export const formatDate = (iso: string) => dateTime.format(new Date(iso));

/** Wartość dla pola datetime-local, w strefie przeglądarki. */
export function toLocalInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function statusLabel(tournament: TournamentSummary): string {
  if (tournament.status === 'draft') return 'Szkic';
  if (tournament.status === 'running') return 'W trakcie';
  if (tournament.status === 'finished') return 'Zakończony';
  if (tournament.inviteOnly) return 'Tylko na zaproszenie';
  return tournament.registrationOpen ? 'Zapisy otwarte' : 'Zapisy zamknięte';
}

export function describeStage(stage: StageConfig): string {
  if (stage.format === 'swiss') {
    return `Swiss, mecze BO${stage.bestOf}, o awans i odpadnięcie BO${stage.decidingBestOf}`;
  }
  if (stage.format === 'groups') {
    const split = stage.groups === 1 ? 'Każdy z każdym' : `${stage.groups} ${stage.groups < 5 ? 'grupy' : 'grup'}, każdy z każdym`;
    return `${split}, mecze BO${stage.bestOf}`;
  }
  if (stage.format === 'double_elimination') {
    return `Double Elimination, mecze BO${stage.bestOf}, wielki finał BO${stage.finalBestOf}`;
  }
  const third = stage.thirdPlace ? ', z meczem o 3. miejsce' : '';
  return `Single Elimination, mecze BO${stage.bestOf}, finał BO${stage.finalBestOf}${third}`;
}
