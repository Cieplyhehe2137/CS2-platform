import { createHash, randomBytes } from 'node:crypto';
import express, { Router } from 'express';
import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import { MAX_LOGO_BYTES, MAX_PLAYERS, MAX_SUBSTITUTES } from '../shared/api.ts';
import type { FoundTeam, Invite, MemberRole, MyTeam, Team, TeamMember, TeamSummary } from '../shared/api.ts';
import { containing, queryParam, requireOrganizer } from './admin.ts';
import { currentUser, requireUser } from './auth.ts';
import type { User } from './auth.ts';
import { isDuplicate, rows, run, transaction } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { HttpError, idParam, textField, titleField } from './http.ts';

export interface TeamRow {
  id: number;
  name: string;
  tag: string;
  captainId: number;
  inviteToken: string;
  logoVersion: string | null;
}

export const SELECT_TEAM = `
  SELECT t.id, t.name, t.tag, t.captain_id AS captainId, t.invite_token AS inviteToken,
         l.version AS logoVersion
  FROM teams t LEFT JOIN team_logos l ON l.team_id = t.id`;

const LIMITS: Record<MemberRole, number> = { player: MAX_PLAYERS, substitute: MAX_SUBSTITUTES };
const newInviteToken = () => randomBytes(16).toString('base64url');
const notFound = () => new HttpError(404, 'NOT_FOUND', 'Nie ma takiej drużyny.');
const badInvite = () => new HttpError(404, 'INVITE_NOT_FOUND', 'To zaproszenie jest nieaktualne.');

function inviteParam(req: Request): string {
  const { token } = req.params;
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(token)) throw badInvite();
  return token;
}

export const summary = (team: TeamRow): TeamSummary => ({
  id: team.id,
  name: team.name,
  tag: team.tag,
  logoUrl: team.logoVersion ? `/api/teams/${team.id}/logo?v=${team.logoVersion}` : null,
});

export async function teamsOf(db: Db, userId: number): Promise<MyTeam[]> {
  const found = await rows<TeamRow>(db, `${SELECT_TEAM}
    JOIN team_members m ON m.team_id = t.id WHERE m.user_id = ? ORDER BY t.name`, [userId]);
  return found.map((team) => ({ ...summary(team), isCaptain: team.captainId === userId }));
}

function membersOf(db: Queryable, teamId: number): Promise<TeamMember[]> {
  return rows<TeamMember>(db, `
    SELECT u.id, u.nick, u.avatar, u.steam_id AS steamId, m.role
    FROM team_members m JOIN users u ON u.id = m.user_id
    WHERE m.team_id = ? ORDER BY m.role, m.joined_at, u.id`, [teamId]);
}

function nameAndTag(req: Request): { name: string; tag: string } {
  const name = titleField(req, 'name', 32);
  const tag = textField(req, 'tag');
  if (!/^[\p{L}\p{N}]{2,5}$/u.test(tag)) {
    throw new HttpError(400, 'INVALID_INPUT', 'Tag musi mieć od 2 do 5 liter lub cyfr.');
  }
  return { name, tag };
}

async function withUniqueName<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isDuplicate(error)) throw new HttpError(409, 'NAME_TAKEN', 'Ta nazwa drużyny jest już zajęta.');
    throw error;
  }
}

/** Typ po zawartości pliku; nagłówek od klienta nic nie gwarantuje. */
function imageType(data: Buffer): string | null {
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function teamsRouter(db: Db): Router {
  const router = Router();

  async function show(teamId: number, viewer: User | null): Promise<Team> {
    const [team] = await rows<TeamRow>(db, `${SELECT_TEAM} WHERE t.id = ?`, [teamId]);
    if (!team) throw notFound();
    const tournaments = await rows<{ slug: string; name: string; startsAt: Date }>(db, `
      SELECT t.slug, t.name, t.starts_at AS startsAt
      FROM registrations r JOIN tournaments t ON t.id = r.tournament_id
      WHERE r.team_id = ? AND r.status = 'accepted' AND t.status <> 'draft'
      ORDER BY t.starts_at DESC`, [teamId]);
    return {
      ...summary(team),
      captainId: team.captainId,
      members: await membersOf(db, teamId),
      tournaments: tournaments.map((entry) => ({ ...entry, startsAt: entry.startsAt.toISOString() })),
      inviteToken: viewer?.id === team.captainId ? team.inviteToken : null,
    };
  }

  /** Blokuje wiersz drużyny, więc zmiany jednego składu idą po kolei. */
  async function editTeam(
    req: Request,
    work: (tx: PoolConnection, context: {
      user: User; captainId: number; members: TeamMember[];
    }) => Promise<void>,
    access: 'captain' | 'anyone' = 'captain',
  ): Promise<{ user: User; teamId: number }> {
    const user = await requireUser(db, req);
    const teamId = idParam(req, 'id');
    await transaction(db, async (tx) => {
      const [team] = await rows<{ captainId: number }>(
        tx, 'SELECT captain_id AS captainId FROM teams WHERE id = ? FOR UPDATE', [teamId],
      );
      if (!team) throw notFound();
      if (access === 'captain' && team.captainId !== user.id) {
        throw new HttpError(403, 'NOT_CAPTAIN', 'Tylko kapitan może to zrobić.');
      }
      await work(tx, { user, captainId: team.captainId, members: await membersOf(tx, teamId) });
    });
    return { user, teamId };
  }

  const member = (members: TeamMember[], id: number): TeamMember => {
    const found = members.find((candidate) => candidate.id === id);
    if (!found) throw new HttpError(404, 'NOT_A_MEMBER', 'Tego gracza nie ma w drużynie.');
    return found;
  };
  const hasRoom = (members: TeamMember[], role: MemberRole) =>
    members.filter((candidate) => candidate.role === role).length < LIMITS[role];
  const freeRole = (members: TeamMember[]): MemberRole | null =>
    hasRoom(members, 'player') ? 'player' : hasRoom(members, 'substitute') ? 'substitute' : null;

  router.post('/teams', async (req, res) => {
    const user = await requireUser(db, req);
    const { name, tag } = nameAndTag(req);
    const teamId = await withUniqueName(() => transaction(db, async (tx) => {
      const { insertId } = await run(tx,
        'INSERT INTO teams (name, tag, captain_id, invite_token) VALUES (?, ?, ?, ?)',
        [name, tag, user.id, newInviteToken()]);
      await run(tx, "INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'player')",
        [insertId, user.id]);
      return insertId;
    }));
    res.status(201).json(await show(teamId, user));
  });

  // Organizator wybiera stąd drużynę, którą dopisuje do turnieju.
  router.get('/teams', async (req, res) => {
    await requireOrganizer(db, req);
    const query = queryParam(req, 32);
    const found = await rows<TeamRow & { captain: string; players: number }>(db, `
      SELECT s.*, u.nick AS captain,
        (SELECT COUNT(*) FROM team_members m WHERE m.team_id = s.id AND m.role = 'player') AS players
      FROM (${SELECT_TEAM}) s JOIN users u ON u.id = s.captainId
      WHERE u.steam_id NOT LIKE 'x%' AND (s.name LIKE ? OR s.tag = ?)
      ORDER BY CHAR_LENGTH(s.name), s.name LIMIT 20`, [containing(query), query]);
    res.json(found.map((team): FoundTeam => ({ ...summary(team), captain: team.captain, players: Number(team.players) })));
  });

  router.get('/teams/:id', async (req, res) => {
    res.json(await show(idParam(req, 'id'), await currentUser(db, req)));
  });

  router.patch('/teams/:id', async (req, res) => {
    const { user, teamId } = await withUniqueName(() => editTeam(req, async (tx) => {
      const { name, tag } = nameAndTag(req);
      await run(tx, 'UPDATE teams SET name = ?, tag = ? WHERE id = ?', [name, tag, idParam(req, 'id')]);
    }));
    res.json(await show(teamId, user));
  });

  router.delete('/teams/:id', async (req, res) => {
    await editTeam(req, async (tx) => {
      const teamId = idParam(req, 'id');
      const active = await rows(tx,
        "SELECT id FROM registrations WHERE team_id = ? AND status <> 'rejected' LIMIT 1", [teamId]);
      if (active.length > 0) {
        throw new HttpError(409, 'TEAM_IN_TOURNAMENT', 'Drużyna jest zgłoszona do turnieju. Najpierw ją wypisz. Po starcie turnieju nie da się jej usunąć.');
      }
      await run(tx, 'DELETE FROM registrations WHERE team_id = ?', [teamId]);
      await run(tx, 'DELETE FROM teams WHERE id = ?', [teamId]);
    });
    res.status(204).end();
  });

  router.get('/teams/:id/logo', async (req, res) => {
    const [logo] = await rows<{ mime: string; data: Buffer }>(
      db, 'SELECT mime, data FROM team_logos WHERE team_id = ?', [idParam(req, 'id')],
    );
    if (!logo) throw new HttpError(404, 'NOT_FOUND', 'Drużyna nie ma logo.');
    res.set('Cache-Control', 'public, max-age=31536000, immutable').type(logo.mime).send(logo.data);
  });

  router.put('/teams/:id/logo',
    express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: MAX_LOGO_BYTES }),
    async (req, res) => {
      const data: unknown = req.body;
      const mime = Buffer.isBuffer(data) ? imageType(data) : null;
      if (!Buffer.isBuffer(data) || !mime) {
        throw new HttpError(400, 'INVALID_LOGO', 'Logo musi być plikiem PNG, JPG lub WebP.');
      }
      const version = createHash('sha256').update(data).digest('hex').slice(0, 12);
      const { user, teamId } = await editTeam(req, async (tx) => {
        await run(tx, 'REPLACE INTO team_logos (team_id, mime, version, data) VALUES (?, ?, ?, ?)',
          [idParam(req, 'id'), mime, version, data]);
      });
      res.json(await show(teamId, user));
    });

  router.post('/teams/:id/invite', async (req, res) => {
    const { user, teamId } = await editTeam(req, async (tx) => {
      await run(tx, 'UPDATE teams SET invite_token = ? WHERE id = ?', [newInviteToken(), idParam(req, 'id')]);
    });
    res.json(await show(teamId, user));
  });

  router.put('/teams/:id/captain', async (req, res) => {
    const { user, teamId } = await editTeam(req, async (tx, { members }) => {
      const target = member(members, Number(req.body?.userId));
      await run(tx, 'UPDATE teams SET captain_id = ? WHERE id = ?', [target.id, idParam(req, 'id')]);
    });
    res.json(await show(teamId, user));
  });

  router.patch('/teams/:id/members/:userId', async (req, res) => {
    const role: unknown = req.body?.role;
    if (role !== 'player' && role !== 'substitute') {
      throw new HttpError(400, 'INVALID_INPUT', 'Nieznana rola.');
    }
    const { user, teamId } = await editTeam(req, async (tx, { members }) => {
      const target = member(members, idParam(req, 'userId'));
      if (target.role === role) return;
      if (!hasRoom(members, role)) {
        throw new HttpError(409, 'ROLE_FULL', role === 'player'
          ? `W składzie może być najwyżej ${MAX_PLAYERS} graczy.`
          : `Rezerwowych może być najwyżej ${MAX_SUBSTITUTES}.`);
      }
      await run(tx, 'UPDATE team_members SET role = ? WHERE team_id = ? AND user_id = ?',
        [role, idParam(req, 'id'), target.id]);
    });
    res.json(await show(teamId, user));
  });

  // Kapitan usuwa każdego poza sobą, a zwykły członek tylko siebie.
  router.delete('/teams/:id/members/:userId', async (req, res) => {
    const { user, teamId } = await editTeam(req, async (tx, { user: actor, captainId, members }) => {
      const targetId = idParam(req, 'userId');
      if (actor.id !== captainId && actor.id !== targetId) {
        throw new HttpError(403, 'NOT_CAPTAIN', 'Tylko kapitan może to zrobić.');
      }
      member(members, targetId);
      if (targetId === captainId) {
        throw new HttpError(409, 'CAPTAIN_CANNOT_LEAVE', 'Najpierw przekaż komuś opaskę kapitana albo usuń drużynę.');
      }
      await run(tx, 'DELETE FROM team_members WHERE team_id = ? AND user_id = ?',
        [idParam(req, 'id'), targetId]);
    }, 'anyone');
    res.json(await show(teamId, user));
  });

  router.get('/invites/:token', async (req, res) => {
    const viewer = await currentUser(db, req);
    const [team] = await rows<TeamRow>(db, `${SELECT_TEAM} WHERE t.invite_token = ?`, [inviteParam(req)]);
    if (!team) throw badInvite();
    const members = await membersOf(db, team.id);
    const invite: Invite = {
      team: summary(team),
      alreadyMember: members.some((candidate) => candidate.id === viewer?.id),
      full: freeRole(members) === null,
    };
    res.json(invite);
  });

  router.post('/invites/:token/join', async (req, res) => {
    const user = await requireUser(db, req);
    const token = inviteParam(req);
    const teamId = await transaction(db, async (tx) => {
      const [team] = await rows<{ id: number }>(
        tx, 'SELECT id FROM teams WHERE invite_token = ? FOR UPDATE', [token],
      );
      if (!team) throw badInvite();
      const members = await membersOf(tx, team.id);
      if (members.some((candidate) => candidate.id === user.id)) return team.id;
      const role = freeRole(members);
      if (!role) throw new HttpError(409, 'TEAM_FULL', 'Skład tej drużyny jest już pełny.');
      await run(tx, 'INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)',
        [team.id, user.id, role]);
      return team.id;
    });
    res.json(await show(teamId, user));
  });

  return router;
}
