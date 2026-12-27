import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import express, { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { serverMap } from '../shared/cs2.ts';
import { MAX_SAY } from '../shared/play.ts';
import type { ServerAction } from '../shared/play.ts';
import { MAX_SERVERS } from '../shared/tournament.ts';
import { audit } from './audit.ts';
import type { Config } from './config.ts';
import { fromJson, rows, run, transaction } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { applyEvent, GAME_EVENTS, gameResult, restoreTo } from './game-score.ts';
import { HttpError, idParam, textField, titleField } from './http.ts';
import { MATCH, matchAccess, saveRoom, teamNames } from './match-access.ts';
import type { MatchContext } from './match-access.ts';
import { loadGames, loadStages, loadVetoes, matchesOf, openReports, saveState, updateState, vetoOf } from './play-state.ts';
import type { StageState } from './play-state.ts';
import { deleteStats, restoreStats, saveRoundStats } from './player-stats.ts';
import { withRcon } from './rcon.ts';
import type { Rcon } from './rcon.ts';
import { invalid, tournamentAccess } from './tournament-access.ts';

const TOKEN_HEADER = 'x-match-token';
const POLLS = 12;
const WARMUP_MS = 2_000;
const POLL_MS = 600;

const conflict = (code: string, message: string) => new HttpError(409, code, message);
const matchUrl = (config: Config, id: number) => `${config.origin}/api/server/matches/${id}`;
const sha256 = (text: string) => createHash('sha256').update(text).digest();

interface ServerRow {
  id: number;
  address: string;
  password: string;
}

interface ServerStatus {
  gamestate: string;
  paused: boolean;
  matchid?: number;
  loaded_config_file?: string;
  round_number?: number;
}

async function readStatus(rcon: Rcon): Promise<ServerStatus> {
  const text = await rcon.exec('get5_status');
  try {
    const status = JSON.parse(text) as Partial<ServerStatus> | null;
    if (typeof status?.gamestate === 'string') return { paused: false, ...status, gamestate: status.gamestate };
  } catch { /* Bez pluginu serwer odpowiada zwykłym tekstem. */ }
  throw conflict('NO_MATCHZY', 'Na tym serwerze nie działa plugin MatchZy.');
}

/** Serwer wykonuje polecenia z opóźnieniem, więc skutek sprawdzamy w jego stanie. */
async function waitFor(rcon: Rcon, done: (status: ServerStatus) => boolean): Promise<boolean> {
  for (let i = 0; i < POLLS; i++) {
    if (done(await readStatus(rcon))) return true;
    await sleep(POLL_MS);
  }
  return false;
}

/**
 * Tekst na czat gry. Średnik, cudzysłów i `//` coś znaczą w konsoli, a sędzia nie może
 * w ten sposób wykonać na serwerze dowolnej komendy. Zostają litery, cyfry i zwykła interpunkcja.
 */
export const chatText = (text: string) =>
  text.replace(/[^\p{L}\p{N} .,!?:()+-]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_SAY);

/** Serwery turnieju i polecenia sędziego. */
export function gameServerRouter(db: Db, config: Config): Router {
  const router = Router();
  const { edit } = tournamentAccess(db);
  const { onMatch } = matchAccess(db);
  const connect = <T>({ address, password }: Omit<ServerRow, 'id'>, work: (rcon: Rcon) => Promise<T>) =>
    withRcon({ address, password, allowPrivate: config.devLogin }, work);

  router.post('/tournaments/:slug/servers', async (req, res) => {
    const name = titleField(req, 'name', 40);
    const address = textField(req, 'address');
    const password: unknown = req.body?.rconPassword;
    const port = Number(address.split(':')[1] ?? 27015);
    if (!/^[A-Za-z0-9.-]{1,110}(:\d{1,5})?$/.test(address) || port < 1 || port > 65535) throw invalid('Adres serwera to np. 203.0.113.7:27015.');
    if (typeof password !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(password)) {
      throw invalid('Podaj hasło zdalnej konsoli: do 64 znaków, bez spacji i polskich liter.');
    }
    const allowed = async (tx: Queryable, tournamentId: number) => {
      const existing = await rows(tx, 'SELECT id FROM game_servers WHERE tournament_id = ?', [tournamentId]);
      if (existing.length >= MAX_SERVERS) throw conflict('TOO_MANY_SERVERS', `Turniej może mieć najwyżej ${MAX_SERVERS} serwerów.`);
    };
    // Najpierw uprawnienia, potem połączenie, i to poza transakcją: serwer może odpowiadać długo.
    await edit(req, 'organizer', (tx, { id }) => allowed(tx, id), 'any');
    await connect({ address, password }, readStatus);
    res.status(201).json(await edit(req, 'organizer', async (tx, { id }) => {
      await allowed(tx, id);
      await run(tx, 'INSERT INTO game_servers (tournament_id, name, address, rcon_password) VALUES (?, ?, ?, ?)',
        [id, name, address, password]);
    }, 'any'));
  });

  router.delete('/tournaments/:slug/servers/:serverId', async (req, res) => {
    const server = idParam(req, 'serverId');
    res.json(await edit(req, 'organizer', async (tx, { id }) => {
      await run(tx, 'DELETE FROM game_servers WHERE id = ? AND tournament_id = ?', [server, id]);
    }, 'any'));
  });

  async function findServer({ tx, tournamentId }: MatchContext, id: number): Promise<ServerRow> {
    const [server] = await rows<ServerRow>(tx, `
      SELECT id, address, rcon_password AS password FROM game_servers WHERE id = ? AND tournament_id = ?`, [id, tournamentId]);
    if (!server) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego serwera.');
    return server;
  }

  /** Mecz z tej strony, którego nikt już nie potrzebuje: zresetowany albo z wynikiem wpisanym ręcznie. */
  async function isAbandoned({ matchid, loaded_config_file: source }: ServerStatus): Promise<boolean> {
    if (!matchid || source !== matchUrl(config, matchid)) return false;
    const [row] = await rows<{ matchKey: string; state: StageState | string }>(db, `
      SELECT g.match_key AS matchKey, s.state FROM server_matches g JOIN stages s ON s.id = g.stage_id WHERE g.id = ?`, [matchid]);
    const match = row && matchesOf(fromJson(row.state)).find((candidate) => candidate.id === row.matchKey);
    return match?.status !== 'ready' && match?.status !== 'live';
  }

  // Wczytuje mecz: serwer sam pobiera ze strony mapy, strony i składy.
  router.post(`${MATCH}/server`, async (req, res) => {
    const serverId: unknown = req.body?.serverId;
    if (typeof serverId !== 'number' || !Number.isInteger(serverId)) throw invalid('Wybierz serwer.');
    const assertLoadable = ({ match, veto, mapPool }: MatchContext) => {
      if (match.status !== 'ready' && match.status !== 'live') throw conflict('INVALID_STATE', 'Tego meczu nie można teraz wczytać na serwer.');
      if (!mapPool) throw conflict('NO_VETO', 'Serwer bierze mapy z veta, a w tym turnieju go nie ma.');
      if (!veto || veto.next) throw conflict('VETO_PENDING', 'Najpierw dokończcie veto map.');
    };
    const found: { server?: ServerRow } = {};
    await onMatch(req, 'judge', async (context) => {
      assertLoadable(context);
      found.server = await findServer(context, serverId);
    });
    const server = found.server!;
    const token = randomBytes(24).toString('hex');
    const joinPassword = randomBytes(5).toString('hex');
    let id = 0;
    try {
      await connect(server, async (rcon) => {
        const before = await readStatus(rcon);
        let free = before.gamestate === 'none';
        const abandoned = !free && await isAbandoned(before);
        // Po serii MatchZy czyści serwer z opóźnieniem i nie patrzy, czy wczytano już następny mecz.
        // Skrócenie tego czekania skasowałoby nowy mecz w trakcie gry.
        if (abandoned && before.gamestate === 'post_game') {
          throw conflict('SERVER_FINISHING', 'Serwer kończy jeszcze poprzedni mecz. Spróbuj ponownie za minutę.');
        }
        if (abandoned) {
          await rcon.exec('css_endmatch');
          free = await waitFor(rcon, (status) => status.gamestate === 'none');
        }
        if (!free) {
          throw conflict('SERVER_BUSY', 'Na tym serwerze jest już wczytany mecz. Zakończ go albo wybierz inny serwer.');
        }
        await onMatch(req, 'judge', async (context) => {
          assertLoadable(context);
          const { tx, stage, match } = context;
          await run(tx, 'DELETE FROM server_matches WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);
          await deleteStats(tx, stage.id, match.id);
          id = (await run(tx, `INSERT INTO server_matches (stage_id, match_key, team_a, team_b, server_id, token_hash, maps)
            VALUES (?, ?, ?, ?, ?, ?, '[]')`,
          [stage.id, match.id, Number(match.teamA), Number(match.teamB), server.id, sha256(token)])).insertId;
        });
        await rcon.exec(`sv_password "${joinPassword}"`);
        await rcon.exec(`matchzy_loadmatch_url "${matchUrl(config, id)}" "${TOKEN_HEADER}" "${token}"`);
        if (!await waitFor(rcon, (status) => status.matchid === id)) {
          throw conflict('LOAD_FAILED', 'Serwer nie wczytał meczu. Sprawdź, czy może połączyć się z tą stroną.');
        }
      });
    } catch (error) {
      if (id) await run(db, 'DELETE FROM server_matches WHERE id = ?', [id]);
      throw error;
    }
    res.json(await onMatch(req, 'judge', async (context) => {
      if (context.game?.id !== id) throw conflict('LOAD_REPLACED', 'W tym czasie mecz się zmienił. Odśwież stronę.');
      await run(context.tx, "UPDATE server_matches SET phase = 'loaded' WHERE id = ? AND phase = 'loading'", [id]);
      await saveRoom(context, { server_address: server.address, server_password: joinPassword });
      await context.log('server_load');
    }));
  });

  router.post(`${MATCH}/server/command`, async (req, res) => {
    const { command, expected, note, round } = parseCommand(req);
    const found: { server?: ServerRow; id?: number; ended?: boolean } = {};
    await onMatch(req, 'judge', async (context) => {
      if (!context.game || context.game.phase === 'loading') throw conflict('NO_SERVER', 'Ten mecz nie jest wczytany na serwer.');
      found.server = await findServer(context, context.game.serverId);
      found.id = context.game.id;
      found.ended = context.game.phase === 'ended';
    });
    const { action } = req.body as { action: ServerAction };
    await connect(found.server!, async (rcon) => {
      const loaded = (await readStatus(rcon)).matchid === found.id;
      // Serwer mógł się zrestartować, a po serii sam sprząta. Zakończenie ma wtedy tylko odpiąć mecz na stronie.
      if ((!loaded || found.ended) && action === 'end') return;
      if (!loaded) throw conflict('OTHER_MATCH', 'Na serwerze nie ma już tego meczu. Zakończ go tutaj i wczytaj od nowa.');
      const reply = await rcon.exec(command);
      if (expected && !await waitFor(rcon, (status) => expected(status, found.id!))) {
        const reason = reply.replace(/^\[MatchZy\]\s*/, '').slice(0, 200);
        throw conflict('SERVER_REFUSED', `Serwer nie wykonał polecenia${reason && `: ${reason}`}`);
      }
      if (action === 'start') {
        // Tuż po zmianie mapy gra potrafi zostać w rozgrzewce, choć MatchZy już zaczął mecz.
        await sleep(WARMUP_MS);
        await rcon.exec('mp_warmup_end');
      }
    });
    res.json(await onMatch(req, 'judge', async (context) => {
      const { tx, game } = context;
      if (game?.id === found.id) {
        // To samo przyniosą zdarzenia, ale mogą się spóźnić albo zginąć.
        if (action === 'end') await run(tx, 'DELETE FROM server_matches WHERE id = ?', [game!.id]);
        if (action === 'pause' || action === 'unpause') {
          await run(tx, 'UPDATE server_matches SET paused = ? WHERE id = ?', [action === 'pause', game!.id]);
        }
        if (round !== null && game!.maps.length > 0) {
          await run(tx, 'UPDATE server_matches SET paused = TRUE, maps = ? WHERE id = ?',
            [JSON.stringify(restoreTo(game!.maps, game!.maps.length - 1, round)), game!.id]);
          await restoreStats(tx, context.stage.id, context.match.id, game!.maps.length - 1, round);
        }
      }
      await context.log(`server_${action}`, note ? { note } : {});
    }));
  });

  return router;
}

interface Command {
  command: string;
  /** Po czym poznać, że serwer wykonał polecenie; null, gdy nie da się tego sprawdzić. */
  expected: ((status: ServerStatus, id: number) => boolean) | null;
  note: string | null;
  round: number | null;
}

/** Jedyne miejsce, w którym powstają komendy sędziego. */
function parseCommand(req: Request): Command {
  const base = { note: null, round: null };
  switch (req.body?.action as ServerAction) {
    case 'start':
      return { ...base, command: 'css_start', expected: (status) => status.gamestate !== 'warmup' && status.gamestate !== 'none' };
    case 'pause':
      return { ...base, command: 'css_forcepause', expected: (status) => status.paused };
    case 'unpause':
      return { ...base, command: 'css_forceunpause', expected: (status) => !status.paused };
    case 'end':
      return { ...base, command: 'css_endmatch', expected: (status, id) => status.matchid !== id || status.gamestate === 'none' };
    case 'restore': {
      const round: unknown = req.body.round;
      if (typeof round !== 'number' || !Number.isInteger(round) || round < 0 || round > 200) throw invalid('Wybierz, do której rundy cofnąć mecz.');
      return {
        command: `css_restore ${round}`, round, note: `do stanu po rundzie ${round}`,
        expected: (status) => status.paused && status.round_number === round,
      };
    }
    case 'say': {
      const text = chatText(textField(req, 'text'));
      if (!text) throw invalid('Napisz wiadomość.');
      return { ...base, command: `css_asay ${text}`, expected: null, note: text };
    }
    default:
      throw invalid('Nieznane polecenie.');
  }
}

/**
 * Adresy dla serwera gry. Nie ma tu ciasteczek ani nagłówka Origin, a wpuszcza token,
 * który serwer dostał przy wczytaniu meczu i który działa tylko dla tego jednego meczu.
 */
export function gameEventsRouter(db: Db, config: Config): Router {
  const router = Router();
  interface Loaded { id: number; tokenHash: Buffer; matchKey: string; stageId: number; tournamentId: number; mapPool: string[] | null; ownerId: number }

  async function find(source: Queryable, req: Request): Promise<Loaded> {
    const token = req.headers[TOKEN_HEADER];
    const [loaded] = await rows<Loaded>(source, `
      SELECT g.id, g.token_hash AS tokenHash, g.match_key AS matchKey, g.stage_id AS stageId,
             t.id AS tournamentId, t.map_pool AS mapPool, t.owner_id AS ownerId
      FROM server_matches g JOIN stages s ON s.id = g.stage_id JOIN tournaments t ON t.id = s.tournament_id
      WHERE g.id = ?`, [idParam(req, 'id')]);
    if (!loaded || typeof token !== 'string' || !timingSafeEqual(loaded.tokenHash, sha256(token))) {
      throw new HttpError(401, 'BAD_TOKEN', 'Nieznany mecz albo zły token.');
    }
    return { ...loaded, mapPool: fromJson(loaded.mapPool) };
  }
  // Treść czytamy dopiero po sprawdzeniu tokenu.
  const authorize: RequestHandler = async (req, _res, next) => {
    await find(db, req);
    next();
  };

  async function vetoIn(source: Queryable, state: StageState, { matchKey, stageId, mapPool }: Loaded) {
    const match = matchesOf(state).find((candidate) => candidate.id === matchKey);
    const moves = (await loadVetoes(source, stageId)).find((entry) => entry.matchKey === matchKey)?.moves;
    return match && { match, veto: vetoOf(state, match, mapPool, moves) };
  }

  router.get('/server/matches/:id', async (req, res) => {
    const loaded = await find(db, req);
    const state = (await loadStages(db, loaded.tournamentId)).find((stage) => stage.id === loaded.stageId)?.state;
    const found = state && await vetoIn(db, state, loaded);
    if (!found?.veto) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego meczu.');
    const { match, veto } = found;
    const teams = await rows<{ id: number; name: string }>(db, `
      SELECT r.id, t.name FROM registrations r JOIN teams t ON t.id = r.team_id WHERE r.id IN (?, ?)`,
    [Number(match.teamA), Number(match.teamB)]);
    const players = await rows<{ registrationId: number; steamId: string }>(db, `
      SELECT p.registration_id AS registrationId, u.steam_id AS steamId
      FROM registration_players p JOIN users u ON u.id = p.user_id WHERE p.registration_id IN (?, ?)`,
    [Number(match.teamA), Number(match.teamB)]);
    // Organizatorzy i sędziowie oglądają z trybu widza, bo kogoś spoza listy serwer wyrzuca.
    const staff = await rows<{ steamId: string }>(db, `
      SELECT u.steam_id AS steamId FROM users u
      WHERE u.id = ? OR u.id IN (SELECT user_id FROM tournament_judges WHERE tournament_id = ?)
        OR u.id IN (SELECT user_id FROM tournament_co_organizers WHERE tournament_id = ?)`,
    [loaded.ownerId, loaded.tournamentId, loaded.tournamentId]);
    const steamIds = (list: { steamId: string }[]) => list.map(({ steamId }) => steamId).filter((steamId) => /^\d{17}$/.test(steamId));
    const team = (id: string | null) => ({
      name: teams.find((entry) => String(entry.id) === id)?.name ?? '',
      players: steamIds(players.filter((player) => String(player.registrationId) === id)),
    });
    res.set('Cache-Control', 'no-store').json({
      matchid: loaded.id,
      team1: team(match.teamA),
      team2: team(match.teamB),
      spectators: { players: steamIds(staff).filter((steamId) => !players.some((player) => player.steamId === steamId)) },
      num_maps: match.bestOf,
      maplist: veto.maps.map(({ map }) => serverMap(map)),
      map_sides: veto.maps.map(({ startsCt }) => (startsCt === null ? 'knife' : startsCt === 'A' ? 'team1_ct' : 'team2_ct')),
      skip_veto: true,
      clinch_series: true,
      players_per_team: 5,
      cvars: {
        matchzy_remote_log_url: `${matchUrl(config, loaded.id)}/events`,
        matchzy_remote_log_header_key: TOKEN_HEADER,
        matchzy_remote_log_header_value: String(req.headers[TOKEN_HEADER]),
      },
    });
  });

  router.post('/server/matches/:id/events', authorize, express.json({ limit: '200kb' }), async (req, res) => {
    const event = req.body as Record<string, unknown> | undefined;
    if (!event || !GAME_EVENTS.includes(String(event.event))) return void res.status(204).end();
    await transaction(db, async (tx) => {
      const loaded = await find(tx, req);
      await rows(tx, 'SELECT id FROM tournaments WHERE id = ? FOR UPDATE', [loaded.tournamentId]);
      const stages = await loadStages(tx, loaded.tournamentId);
      const stage = stages.find((candidate) => candidate.id === loaded.stageId);
      const game = (await loadGames(tx, loaded.stageId)).find((candidate) => candidate.id === loaded.id);
      const found = stage?.state && await vetoIn(tx, stage.state, loaded);
      if (!stage?.state || !game || !found) return;
      const { match, veto } = found;
      const index = typeof event.map_number === 'number' ? event.map_number : -1;
      const map = veto?.maps[index]?.map;
      // Statystyki są tylko w `round_end`. Ostatnia runda może przyjść już po wyniku meczu.
      if (event.event === 'round_end' && map) await saveRoundStats(tx, loaded.stageId, match, { index, name: map }, event);
      if (match.status !== 'ready' && match.status !== 'live') return;

      if (event.event === 'backup_loaded' && map && Number.isInteger(event.round_number) && Number(event.round_number) >= 0) {
        await restoreStats(tx, loaded.stageId, match.id, index, Number(event.round_number));
      }
      const next = applyEvent(game, event);
      await run(tx, 'UPDATE server_matches SET phase = ?, paused = ?, maps = ? WHERE id = ?',
        [next.phase, next.paused, JSON.stringify(next.maps), game.id]);
      const record = async (action: string, details: object = {}) => audit(tx, loaded.tournamentId, loaded.ownerId, action, {
        stage: stage.position, match: match.id, teams: await teamNames(tx, [match.teamA, match.teamB]), ...details,
      });

      const over = event.event === 'map_result' || event.event === 'series_end';
      const result = over ? gameResult(next.maps, veto?.maps.map(({ map }) => map) ?? [], match.bestOf) : null;
      // Sporu nie rozstrzyga serwer, tylko człowiek.
      const disputed = (await openReports(tx, stage.id)).some((report) => report.matchKey === match.id && report.status === 'disputed');
      if (result && !disputed) {
        await saveState(tx, loaded.tournamentId, stages, stage, updateState(stage.state, match.id, { type: 'report', result }));
        await record('auto_result', { after: result });
      } else if (next.phase === 'live' && match.status === 'ready') {
        await saveState(tx, loaded.tournamentId, stages, stage, updateState(stage.state, match.id, { type: 'start' }));
        await record('auto_start');
      }
    });
    res.status(204).end();
  });

  return router;
}
