/** Kształt odpowiedzi API, wspólny dla serwera i strony. */
export const MAX_PLAYERS = 5;
export const MAX_SUBSTITUTES = 2;
export const MAX_LOGO_BYTES = 512 * 1024;

export type MemberRole = 'player' | 'substitute';

export interface TeamSummary {
  id: number;
  name: string;
  tag: string;
  logoUrl: string | null;
}

export interface MyTeam extends TeamSummary {
  isCaptain: boolean;
}

export interface Me {
  id: number;
  nick: string;
  avatar: string | null;
  isOrganizer: boolean;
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
  /** Turnieje, do których drużyna została przyjęta. */
  tournaments: { slug: string; name: string; startsAt: string }[];
  /** Tylko dla kapitana. */
  inviteToken: string | null;
}

export interface Invite {
  team: TeamSummary;
  alreadyMember: boolean;
  full: boolean;
}

export interface ApiError {
  error: { code: string; message: string };
}
