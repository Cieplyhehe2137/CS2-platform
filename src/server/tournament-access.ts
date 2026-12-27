import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import type { MemberRole } from '../shared/api.ts';
import type { Prize,
  Registration, RegistrationStatus, Tournament, TournamentStatus, TournamentSummary,
} from '../shared/tournament.ts';
import { CHECK_IN_MINUTES } from '../shared/tournament.ts';
import { requireUser } from './auth.ts';
import type { User } from './auth.ts';
import { fromJson, rows, transaction } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError, idParam } from './http.ts';
import { loadStages, playView } from './play-state.ts';
import { SELECT_TEAM, summary as teamSummary } from './teams.ts';
import type { TeamRow } from './teams.ts';

export interface TournamentRow {
  id: number;
  ownerId: number;
  slug: string;
  name: string;
  rules: string;
  status: TournamentStatus;
  maxTeams: number;
  registrationEndsAt: Date;
  startsAt: Date;
  inviteOnly: number;
  captainDates: number;
  registrationOpen: number;
  acceptedTeams: number;
  organizer: string;
  mapPool: string[] | null;
  streamUrl: string | null;
  description: string | null;
  prizes: Prize[] | null;
  endsAt: Date | null;
  finishedAt: Date | null;
  imageVersion: string | null;
  hiddenReason: string | null;
  discord: number;
  ranked: number;
}

/** Turniej razem z osobami, które go prowadzą: właścicielem i współorganizatorami. */
export type ManagedTournament = TournamentRow & { organizerIds: number[] };

export const SELECT_TOURNAMENT = `
  SELECT t.id, t.owner_id AS ownerId, t.slug, t.name, t.rules, t.status, t.max_teams AS maxTeams,
         t.registration_ends_at AS registrationEndsAt, t.starts_at AS startsAt,
         t.invite_only AS inviteOnly, t.captain_dates AS captainDates,
         t.status = 'published' AND NOT t.invite_only AND t.registration_ends_at > UTC_TIMESTAMP() AS registrationOpen,
         (SELECT COUNT(*) FROM registrations r
          WHERE r.tournament_id = t.id AND r.status = 'accepted') AS acceptedTeams,
         t.map_pool AS mapPool, t.stream_url AS streamUrl, u.nick AS organizer,
         t.hidden_reason AS hiddenReason, t.discord_webhook IS NOT NULL AS discord, t.ranked, t.description, t.prizes, t.ends_at AS endsAt, t.finished_at AS finishedAt,
         (SELECT i.version FROM tournament_images i WHERE i.tournament_id = t.id) AS imageVersion
  FROM tournaments t JOIN users u ON u.id = t.owner_id`;

export const checkInOpen = ({ status, startsAt }: TournamentRow) =>
  status === 'published' && Date.now() >= startsAt.getTime() - CHECK_IN_MINUTES * 60_000;

export const invalid = (message: string) => new HttpError(400, 'INVALID_INPUT', message);
const notFound = () => new HttpError(404, 'NOT_FOUND', 'Nie ma takiego turnieju.');

export const notOwner = () => new HttpError(403, 'NOT_OWNER', 'Może to zrobić tylko główny organizator, który utworzył turniej.');

export const summary = (row: TournamentRow): TournamentSummary => ({
  slug: row.slug,
  name: row.name,
  status: row.status,
  inviteOnly: row.inviteOnly === 1,
  registrationOpen: row.registrationOpen === 1,
  isHidden: row.hiddenReason !== null,
  registrationEndsAt: row.registrationEndsAt.toISOString(),
  startsAt: row.startsAt.toISOString(),
  finishedAt: row.finishedAt?.toISOString() ?? null,
  imageUrl: row.imageVersion ? `/api/tournaments/${row.slug}/image?v=${row.imageVersion}` : null,
  maxTeams: row.maxTeams,
  acceptedTeams: row.acceptedTeams,
});

export function slugParam(req: Request): string {
  const { slug } = req.params;
  if (typeof slug !== 'string' || !/^[a-z0-9-]{1,60}$/.test(slug)) throw notFound();
  return slug;
}

/** Odczyt turnieju i zmiany pod blokadą, wspólne dla zapisów i rozgrywek. */
export function tournamentAccess(db: Db) {
  async function find(source: Queryable, slug: string, viewer: User | null): Promise<ManagedTournament> {
    const [row] = await rows<TournamentRow>(source, `${SELECT_TOURNAMENT} WHERE t.slug = ?`, [slug]);
    if (!row) throw notFound();
    const coOrganizers = await rows<{ id: number }>(source,
      'SELECT user_id AS id FROM tournament_co_organizers WHERE tournament_id = ?', [row.id]);
    const organizerIds = [row.ownerId, ...coOrganizers.map(({ id }) => id)];
    const isManager = viewer !== null && organizerIds.includes(viewer.id);
    if (row.status === 'draft' && !isManager) throw notFound();
    if (row.hiddenReason !== null && !isManager && !viewer?.isAdmin) throw notFound();
    return { ...row, mapPool: fromJson(row.mapPool), prizes: fromJson(row.prizes), organizerIds };
  }

  async function show(slug: string, viewer: User | null): Promise<Tournament> {
    const row = await find(db, slug, viewer);
    const canManage = viewer !== null && row.organizerIds.includes(viewer.id);
    const [stages, registrations, teams, players, judges, coOrganizers, announcements, servers, invites] = await Promise.all([
      loadStages(db, row.id),
      rows<{ id: number; teamId: number; status: RegistrationStatus; checkedInAt: Date | null }>(db, `
        SELECT id, team_id AS teamId, status, checked_in_at AS checkedInAt FROM registrations WHERE tournament_id = ?
        ORDER BY status = 'accepted' DESC, seed, id`, [row.id]),
      rows<TeamRow>(db, `${SELECT_TEAM} JOIN registrations r ON r.team_id = t.id WHERE r.tournament_id = ?`, [row.id]),
      rows<{ registrationId: number; id: number; nick: string; role: MemberRole }>(db, `
        SELECT p.registration_id AS registrationId, u.id, u.nick, p.role
        FROM registration_players p JOIN users u ON u.id = p.user_id
        WHERE p.tournament_id = ? ORDER BY p.role, u.nick`, [row.id]),
      rows<Tournament['judges'][number]>(db, `
        SELECT u.id, u.nick, u.avatar FROM tournament_judges j JOIN users u ON u.id = j.user_id
        WHERE j.tournament_id = ? ORDER BY u.nick, u.id`, [row.id]),
      rows<Tournament['coOrganizers'][number]>(db, `
        SELECT u.id, u.nick, u.avatar FROM tournament_co_organizers c JOIN users u ON u.id = c.user_id
        WHERE c.tournament_id = ? ORDER BY u.nick, u.id`, [row.id]),
      rows<{ id: number; text: string; createdAt: Date }>(db, `
        SELECT id, body AS text, created_at AS createdAt FROM announcements
        WHERE tournament_id = ? ORDER BY id DESC`, [row.id]),
      rows<Tournament['servers'][number]>(db,
        'SELECT id, name, address FROM game_servers WHERE tournament_id = ? ORDER BY id', [row.id]),
      canManage && row.status === 'published' ? rows<Tournament['invites'][number]>(db,
        'SELECT id, token, note FROM tournament_invites WHERE tournament_id = ? ORDER BY id', [row.id]) : [],
    ]);
    const isJudge = judges.some((judge) => judge.id === viewer?.id);
    const captainOf = (teamId: number) => teams.find((team) => team.id === teamId)?.captainId;
    const own = new Set(registrations
      .filter(({ id, teamId }) => viewer && (captainOf(teamId) === viewer.id
        || players.some((player) => player.registrationId === id && player.id === viewer.id)))
      .map(({ id }) => String(id)));
    const play = await playView(db, stages, row.mapPool, {
      canManage,
      captainDates: row.captainDates === 1,
      viewerId: viewer?.id ?? null,
      captains: new Map(registrations.map(({ id, teamId }) => [id, captainOf(teamId)])),
      isJudge,
      own,
    });
    const teamById = new Map(teams.map((team) => [team.id, team]));
    return {
      ...summary(row),
      rules: row.rules,
      description: row.description ?? '',
      prizes: row.prizes ?? [],
      endsAt: row.endsAt?.toISOString() ?? null,
      organizer: row.organizer,
      coOrganizers,
      canManage,
      isOwner: row.ownerId === viewer?.id,
      checkInOpen: checkInOpen(row),
      hiddenReason: row.hiddenReason,
      ranked: row.ranked === 1,
      streamUrl: row.streamUrl,
      discord: canManage && row.discord === 1,
      canJudge: canManage || isJudge,
      judges,
      servers: canManage || isJudge ? servers : [],
      invites,
      announcements: announcements.map((entry) => ({ ...entry, createdAt: entry.createdAt.toISOString() })),
      mapPool: row.mapPool,
      captainDates: row.captainDates === 1,
      stages: stages.map((stage) => stage.config),
      ...play.view,
      registrations: registrations.flatMap(({ id, teamId, status, checkedInAt }): Registration[] => {
        const team = teamById.get(teamId);
        if (!team) return [];
        const mine = team.captainId === viewer?.id;
        if (status !== 'accepted' && !canManage && !mine) return [];
        return [{
          id,
          team: teamSummary(team),
          status,
          mine,
          withdrawn: play.withdrawn.has(id),
          checkedIn: checkedInAt !== null,
          players: players
            .filter((player) => player.registrationId === id)
            .map(({ registrationId: _, ...player }) => player),
        }];
      }),
    };
  }

  /** Blokuje turniej, więc zapisy, wyniki i decyzje organizatora idą po kolei. */
  async function edit(
    req: Request,
    access: 'owner' | 'organizer' | 'anyone',
    work: (tx: PoolConnection, tournament: ManagedTournament, user: User) => Promise<void>,
    phase: 'signup' | 'play' | 'any' = 'signup',
  ): Promise<Tournament> {
    const user = await requireUser(db, req);
    const slug = slugParam(req);
    await transaction(db, async (tx) => {
      await rows(tx, 'SELECT id FROM tournaments WHERE slug = ? FOR UPDATE', [slug]);
      const tournament = await find(tx, slug, user);
      if (access === 'organizer' && !tournament.organizerIds.includes(user.id)) {
        throw new HttpError(403, 'NOT_MANAGER', 'Tylko organizator tego turnieju może to zrobić.');
      }
      if (access === 'owner' && tournament.ownerId !== user.id) throw notOwner();
      const started = tournament.status === 'running' || tournament.status === 'finished';
      if (phase === 'play' && !started) {
        throw new HttpError(409, 'NOT_STARTED', 'Turniej jeszcze nie wystartował.');
      }
      if (phase === 'signup' && started) {
        throw new HttpError(409, 'ALREADY_STARTED', 'Turniej już wystartował.');
      }
      await work(tx, tournament, user);
    });
    return show(slug, user);
  }

  async function findRegistration(tx: PoolConnection, req: Request, tournamentId: number) {
    const [registration] = await rows<{
      id: number; teamId: number; status: RegistrationStatus; captainId: number;
    }>(tx, `
      SELECT r.id, r.team_id AS teamId, r.status, t.captain_id AS captainId
      FROM registrations r JOIN teams t ON t.id = r.team_id
      WHERE r.id = ? AND r.tournament_id = ?`, [idParam(req, 'registrationId'), tournamentId]);
    if (!registration) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego zgłoszenia.');
    return registration;
  }

  const requireCaptain = (captainId: number | undefined, user: User) => {
    if (captainId !== user.id) {
      throw new HttpError(403, 'NOT_CAPTAIN', 'Tylko kapitan drużyny może to zrobić.');
    }
  };

  return { show, edit, find, findRegistration, requireCaptain };
}
