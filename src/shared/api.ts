/** Kształt odpowiedzi API, wspólny dla serwera i strony. */
export const MAX_PLAYERS = 5;
export const MAX_SUBSTITUTES = 2;
export const MAX_LOGO_BYTES = 512 * 1024;

/** Tak nazywa się w starych turniejach ktoś, kto usunął konto. */
export const DELETED_NICK = 'Usunięty gracz';

export type MemberRole = 'player' | 'substitute';

export interface TeamSummary {
  id: number;
  name: string;
  tag: string;
  logoUrl: string | null;
}

/** Drużyna znaleziona przez organizatora; `players` liczy skład bez rezerwowych. */
export interface FoundTeam extends TeamSummary {
  captain: string;
  players: number;
}

export interface MyTeam extends TeamSummary {
  isCaptain: boolean;
}

/** Konto znalezione przez organizatora. */
export interface Person {
  id: number;
  nick: string;
  avatar: string | null;
  steamId: string;
}

export interface Ban {
  reason: string;
  /** null: bezterminowo. */
  expiresAt: string | null;
}

/** Konto w panelu administratora. */
export interface Account extends Omit<Person, 'id'> {
  /** null, gdy zbanowany SteamID nie ma konta na stronie. */
  id: number | null;
  isOrganizer: boolean;
  isAdmin: boolean;
  ban: Ban | null;
}

export const MAX_REPORT = 500;
/** Po odmowie o rolę organizatora można poprosić ponownie dopiero po tylu dniach. */
export const REQUEST_AGAIN_DAYS = 14;

/** Wniosek zalogowanego gracza o rolę organizatora. */
export interface OrganizerRequest {
  status: 'none' | 'pending' | 'rejected';
  /** Od kiedy po odmowie można poprosić ponownie. */
  againAt: string | null;
}

export type ReportKind = 'teams' | 'tournaments';

/** Sprawy administratora. */
export interface Moderation {
  requests: { user: Person; note: string; createdAt: string }[];
  /** Zebrane po drużynie albo turnieju, od najstarszego zgłoszenia. */
  reports: {
    kind: ReportKind;
    id: number;
    name: string;
    /** Adres na stronie. */
    path: string;
    entries: { reporter: string; reason: string; createdAt: string }[];
  }[];
  hidden: { slug: string; name: string; reason: string }[];
  /** Ostatnie decyzje. */
  log: { id: number; actor: string; action: string; subject: string; createdAt: string }[];
}

export interface Me {
  id: number;
  nick: string;
  avatar: string | null;
  isOrganizer: boolean;
  isAdmin: boolean;
  ban: Ban | null;
  /** Sprawy czekające na administratora; dla innych zawsze 0. */
  toModerate: number;
  /** Nieprzeczytane powiadomienia. */
  unread: number;
  teams: MyTeam[];
}

export interface Session {
  user: Me | null;
  /** Logowanie testowe, dostępne tylko lokalnie. */
  devLogin: boolean;
}

export interface TeamMember {
  id: number;
  nick: string;
  avatar: string | null;
  steamId: string;
  role: MemberRole;
}

export interface Team extends TeamSummary {
  captainId: number;
  members: TeamMember[];
  /** Tylko dla kapitana. */
  inviteToken: string | null;
}

export interface Invite {
  team: TeamSummary;
  alreadyMember: boolean;
  full: boolean;
}

/** Zaproszenie drużyny do turnieju. */
export interface TournamentInvite {
  name: string;
  organizer: string;
  startsAt: string;
  full: boolean;
}

export type NoticeKind =
  // Do organizatorów i sędziów.
  | 'signup' | 'dispute' | 'call'
  // Do kapitana.
  | 'accepted' | 'rejected' | 'check_in' | 'proposal' | 'report' | 'report_reminder'
  // Do całego składu.
  | 'start' | 'advance' | 'enter' | 'opponent' | 'date' | 'date_off' | 'soon' | 'announcement';

export interface Notice {
  id: number;
  kind: NoticeKind;
  tournament: { slug: string; name: string };
  /** Nazwy drużyn, których dotyczy; brak, gdy nie dotyczy żadnej albo jej zgłoszenia już nie ma. */
  teams: string[];
  /** Termin, o którym mowa. */
  at: string | null;
  createdAt: string;
  read: boolean;
}

export interface ApiError {
  error: { code: string; message: string };
}
