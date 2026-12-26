import type { StageConfig, TournamentSummary } from '../../src/shared/tournament.ts';

const dateTime = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const formatDay = (iso: string) => day.format(new Date(iso));
const parts = new Intl.DateTimeFormat('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
/** Osobne kawałki daty do kafelka z terminem. */
export function dateParts(iso: string) {
  const found = new Map(parts.formatToParts(new Date(iso)).map(({ type, value }) => [type, value]));
  return { day: found.get('day'), month: found.get('month'), time: `${found.get('hour')}:${found.get('minute')}` };
}
export const formatDate = (iso: string) => dateTime.format(new Date(iso));

/** Wartość dla pola datetime-local, w strefie przeglądarki. */
export function toLocalInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function statusLabel(tournament: TournamentSummary): string {
  if (tournament.status === 'draft') return 'Szkic';
  if (tournament.status === 'running') return 'W trakcie';
  if (tournament.status === 'finished') return 'Zakończony';
  return tournament.registrationOpen ? 'Zapisy otwarte' : 'Zapisy zamknięte';
}

export function describeStage(stage: StageConfig): string {
  if (stage.format === 'swiss') {
    return `Swiss, mecze BO${stage.bestOf}, o awans i odpadnięcie BO${stage.decidingBestOf}`;
  }
  const third = stage.thirdPlace ? ', z meczem o 3. miejsce' : '';
  return `Single Elimination, mecze BO${stage.bestOf}, finał BO${stage.finalBestOf}${third}`;
}
