import type { MemberRole, Person, TeamSummary } from './api.ts';
import { fitsGroupBrackets } from '../engine/group-brackets.ts';
import type { Elimination } from '../engine/group-brackets.ts';
import { MAX_GROUP_SIZE, MIN_GROUP_SIZE } from '../engine/groups.ts';
import { MAX_TEAMS, MIN_TEAMS } from '../engine/match.ts';
import type { BestOf } from '../engine/match.ts';
import type { RoundProposalView, StageView } from './play.ts';

type StageFormat =
  | { format: 'swiss'; bestOf: BestOf; decidingBestOf: BestOf }
  /** `advance` drużyn wychodzi z każdej grupy; w ostatniej fazie zawsze jedna, czyli zwycięzca grupy. */
  | { format: 'groups'; bestOf: BestOf; groups: number; advance: number }
  /** Drabinka w każdej grupie, grana tylko do wyłonienia awansujących; `openingBestOf` dotyczy pierwszej rundy. */
  | { format: 'group_brackets'; elimination: Elimination; openingBestOf: BestOf; bestOf: BestOf; groups: number; advance: number }
  | { format: 'single_elimination'; bestOf: BestOf; finalBestOf: BestOf; thirdPlace: boolean }
  /** `finalBestOf` dotyczy wielkiego finału, w którym gra się jeden mecz bez przewagi. */
  | { format: 'double_elimination'; bestOf: BestOf; finalBestOf: BestOf };

export type StageConfig = StageFormat & {
  /** Tyle najwyżej rozstawionych drużyn zaczyna turniej dopiero od tej fazy, jak na Majorach. */
  joining?: number;
};

export type BracketConfig = Extract<StageConfig, { finalBestOf: BestOf }>;
export const isBracketConfig = (stage: StageConfig): stage is BracketConfig => 'finalBestOf' in stage;

export type TournamentStatus = 'draft' | 'published' | 'running' | 'finished';
export type RegistrationStatus = 'pending' | 'accepted' | 'rejected';

/** Pola, które ustawia organizator. Daty w ISO 8601. */
export interface TournamentSettings {
  name: string;
  rules: string;
  maxTeams: number;
  /** Drużyny nie zgłaszają się same, a termin zapisów nie ma znaczenia. */
  inviteOnly: boolean;
  /** Kapitanowie mogą sami umówić się na termin meczu. */
  captainDates: boolean;
  registrationEndsAt: string;
  startsAt: string;
  stages: StageConfig[];
  /** Siedem map do veta albo null, gdy drużyny ustalają mapy same. */
  mapPool: string[] | null;
}

/** Nagroda za miejsce albo wyróżnienie, np. MVP. */
export interface Prize {
  name: string;
  prize: string;
}

/** To, co organizator może zmieniać na stronie turnieju w każdej chwili, także po jego końcu. */
export interface TournamentDetails {
  description: string;
  prizes: Prize[];
  /** Planowany koniec. */
  endsAt: string | null;
}

export interface TournamentSummary {
  slug: string;
  name: string;
  status: TournamentStatus;
  inviteOnly: boolean;
  registrationOpen: boolean;
  /** Ukryty przez administratora. */
  isHidden: boolean;
  registrationEndsAt: string;
  startsAt: string;
  /** Kiedy zapadł ostatni wynik. */
  finishedAt: string | null;
  imageUrl: string | null;
  maxTeams: number;
  acceptedTeams: number;
}

export interface ArchivedTournament extends TournamentSummary {
  /** Brak, gdy turniej kończy się bez jednego zwycięzcy, np. na kilku grupach. */
  winner: TeamSummary | null;
}

export interface Archive {
  tournaments: ArchivedTournament[];
  more: boolean;
}

export interface Registration {
  id: number;
  team: TeamSummary;
  status: RegistrationStatus;
  players: { id: number; nick: string; role: MemberRole }[];
  /** Czy oglądający jest kapitanem tej drużyny. */
  mine: boolean;
  /** Wycofana w trakcie turnieju. */
  withdrawn: boolean;
  /** Kapitan potwierdził, że drużyna będzie na starcie. */
  checkedIn: boolean;
}

export interface Tournament extends TournamentSummary, TournamentDetails {
  rules: string;
  stages: StageConfig[];
  mapPool: string[] | null;
  captainDates: boolean;
  /** Właściciel: ten, kto utworzył turniej. */
  organizer: string;
  coOrganizers: Pick<Person, 'id' | 'nick' | 'avatar'>[];
  /** Właściciel albo współorganizator. */
  canManage: boolean;
  /** Tylko właściciel usuwa turniej i zmienia współorganizatorów. */
  isOwner: boolean;
  /** Od godziny przed planowanym startem do faktycznego startu. */
  checkInOpen: boolean;
  /** Powód ukrycia turnieju przez administratora. */
  hiddenReason: string | null;
  /** Czy wyniki dają punkty w rankingu; decyduje administrator strony. */
  ranked: boolean;
  streamUrl: string | null;
  /** Czy wiadomości idą też na Discorda; wie o tym tylko organizator. */
  discord: boolean;
  /** Organizator albo sędzia. */
  canJudge: boolean;
  judges: Pick<Person, 'id' | 'nick' | 'avatar'>[];
  /** Serwery CS2; widzą je tylko organizator i sędziowie. */
  servers: { id: number; name: string; address: string }[];
  /** Zaproszenia, których nikt jeszcze nie przyjął; widzi je tylko organizator. */
  invites: { id: number; token: string; note: string }[];
  /** Od najnowszego. */
  announcements: { id: number; text: string; createdAt: string }[];
  /**
   * Przyjęte drużyny w kolejności rozstawienia, potem reszta. Oczekujące
   * i odrzucone widzą tylko organizator i kapitan danej drużyny.
   */
  registrations: Registration[];
  /** Fazy, które już ruszyły. */
  play: StageView[];
  /** Pary do zatwierdzenia; tylko dla organizatora, gdy pora na nową rundę Swiss. */
  proposal: RoundProposalView | null;
  /** Awansujący w kolejności rozstawienia; tylko dla organizatora, gdy pora na następną fazę. */
  nextSeeds: number[] | null;
  /**
   * Miejsca drużyn w ostatniej fazie, w kolejności rozstawienia; tylko dla organizatora, gdy da się je jeszcze zmienić.
   * `locked` to drużyny, które już grają, więc zostają na miejscu.
   */
  arrangement: { stage: number; teams: number[]; locked: number[] } | null;
}

/** Tyle przed startem kapitanowie mogą zacząć potwierdzać obecność. */
export const CHECK_IN_MINUTES = 60;
export const MAX_JUDGES = 10;
export const MAX_CO_ORGANIZERS = 5;
export const MAX_SERVERS = 10;
export const MAX_INVITES = 64;
export const MAX_ANNOUNCEMENTS = 20;
export const MAX_ANNOUNCEMENT = 1000;

export const MAX_DESCRIPTION = 5000;
export const MAX_PRIZES = 10;
export const MAX_PRIZE_NAME = 40;
export const MAX_PRIZE = 100;
export const MAX_IMAGE_BYTES = 1024 * 1024;

export const MAX_STAGES = 4;

/** Drużyny dochodzące w każdej z faz; na pierwszym miejscu te, które zaczynają od początku. `teams` w kolejności rozstawienia. */
export function splitByStage<T>(stages: readonly StageConfig[], teams: readonly T[]): T[][] {
  let left = [...teams];
  const split = stages.map((): T[] => []);
  for (let index = stages.length - 1; index > 0; index--) {
    split[index] = left.slice(0, stages[index]!.joining ?? 0);
    left = left.slice(split[index]!.length);
  }
  split[0] = left;
  return split;
}

/** Ile drużyn przejdzie dalej, gdy do fazy wejdzie `count`; null, gdy przy tylu faza nie ruszy. */
function advancing(stage: StageConfig, count: number): number | null {
  if (!Number.isInteger(count) || count < MIN_TEAMS || count > MAX_TEAMS) return null;
  if (stage.format === 'swiss') return count === 8 || count === 16 ? count / 2 : null;
  if (stage.format === 'group_brackets') return fitsGroupBrackets(count, stage) ? stage.groups * stage.advance : null;
  if (stage.format !== 'groups') return 1;
  const smallest = Math.floor(count / stage.groups);
  if (smallest < MIN_GROUP_SIZE || smallest <= stage.advance || Math.ceil(count / stage.groups) > MAX_GROUP_SIZE) return null;
  return stage.groups * stage.advance;
}

export interface Misfit {
  /** Numer fazy od 1. */
  position: number;
  /** Tyle drużyn by do niej weszło. */
  teams: number;
}

/** Pierwsza faza, która nie ruszy, gdy turniej zacznie `count` drużyn. */
export function findMisfit(stages: readonly StageConfig[], count: number): Misfit | null {
  let teams = count - stages.reduce((sum, { joining = 0 }) => sum + joining, 0);
  for (const [index, stage] of stages.entries()) {
    teams += stage.joining ?? 0;
    const next = advancing(stage, teams);
    if (next === null) return { position: index + 1, teams };
    teams = next;
  }
  return null;
}

/** Czy da się rozegrać turniej w tym formacie przy tylu drużynach. */
export const allowsTeamCount = (stages: readonly StageConfig[], count: number): boolean => findMisfit(stages, count) === null;

/** Faza, której nie da się zapełnić przy żadnej liczbie drużyn; bierze próbę, która zaszła najdalej. */
export function stuckStage(stages: readonly StageConfig[]): Misfit | null {
  let stuck: Misfit | null = null;
  for (let count = MIN_TEAMS; count <= MAX_TEAMS; count++) {
    const misfit = findMisfit(stages, count);
    if (!misfit) return null;
    if (!stuck || misfit.position > stuck.position) stuck = misfit;
  }
  return stuck;
}

/** Wszystkie liczby drużyn, przy których ten format da się rozegrać. */
export const allowedTeamCounts = (stages: readonly StageConfig[]): number[] =>
  Array.from({ length: MAX_TEAMS - MIN_TEAMS + 1 }, (_, index) => MIN_TEAMS + index)
    .filter((count) => allowsTeamCount(stages, count));
