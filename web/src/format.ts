import type { StageConfig, TournamentSummary } from '../../src/shared/tournament.ts';

const dateTime = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium', timeStyle: 'short' });
const day = new Intl.DateTimeFormat('pl-PL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
export const formatDay = (iso: string) => day.format(new Date(iso));
const time = new Intl.DateTimeFormat('pl-PL', { timeStyle: 'short' });
const monthName = new Intl.DateTimeFormat('pl-PL', { month: 'long', year: 'numeric' });
export const formatTime = (iso: string) => time.format(new Date(iso));
/** Dla miesiąca zapisanego jako RRRR-MM. */
export const formatMonth = (month: string) => monthName.format(new Date(`${month}-15T12:00:00`));
export const formatDate = (iso: string) => dateTime.format(new Date(iso));

/** Wartość dla pola datetime-local, w strefie przeglądarki. */
export function toLocalInput(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function statusLabel(tournament: TournamentSummary): string {
  if (tournament.isHidden) return 'Ukryty';
  if (tournament.status === 'draft') return 'Szkic';
  if (tournament.status === 'running') return 'W trakcie';
  if (tournament.status === 'finished') return 'Zakończony';
  if (tournament.inviteOnly) return 'Tylko na zaproszenie';
  return tournament.registrationOpen ? 'Zapisy otwarte' : 'Zapisy zamknięte';
}

export function describeStage(stage: StageConfig): string {
  return describeFormat(stage) + (stage.joining ? `, dochodzi drużyn: ${stage.joining}` : '');
}

function describeFormat(stage: StageConfig): string {
  if (stage.format === 'group_brackets') {
    const rounds = stage.openingBestOf === stage.bestOf ? '' : `, pierwsza runda BO${stage.openingBestOf}`;
    const kind = stage.elimination === 'double' ? 'Double Elimination' : 'Single Elimination';
    const split = stage.groups === 1 ? 'Kwalifikacje' : `${stage.groups} ${stage.groups < 5 ? 'grupy' : 'grup'}`;
    return `${split}, ${kind}, mecze BO${stage.bestOf}${rounds}, ${stage.groups === 1 ? 'awansuje' : 'z każdej awansuje'}: ${stage.advance}`;
  }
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

const shortDay = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'medium' });
const dayMonth = new Intl.DateTimeFormat('pl', { day: 'numeric', month: 'short' });
/** Bez roku, do terminarza. */
export const formatDayMonth = (iso: string) => dayMonth.format(new Date(iso));
export const formatShortDay = (iso: string) => shortDay.format(new Date(iso));
