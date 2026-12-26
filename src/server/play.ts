import { Router } from 'express';
import type { Request } from 'express';
import type { PoolConnection } from 'mysql2/promise';
import {
  createPlayoffs, createSingleElimination, createSwiss, EngineError, publishSwissRound,
  setSingleEliminationWithdrawal, setSwissWithdrawal, updateSingleElimination, updateSwiss, winningSide,
} from '../engine/index.ts';
import type { EngineErrorCode, MapScore, Match, MatchAction, MatchResult, Pairing, Side } from '../engine/index.ts';
import { isPossibleScore, MAPS } from '../shared/cs2.ts';
import type { HistoryEntry } from '../shared/play.ts';
import { assertNotBanned } from './admin.ts';
import { audit } from './audit.ts';
import type { AuditDetails } from './audit.ts';
import { allowsTeamCount } from '../shared/tournament.ts';
import type { Tournament } from '../shared/tournament.ts';
import type { Veto, VetoMove } from '../shared/veto.ts';
import { DELETED_NICK } from './account.ts';
import { currentUser } from './auth.ts';
import type { User } from './auth.ts';
import { fromJson, rows, run } from './db.ts';
import type { Db, Queryable } from './db.ts';
import { dateValue, HttpError, streamField, textField } from './http.ts';
import { loadRooms, loadStages, loadVetoes, matchesOf, openReports, saveState, vetoOf } from './play-state.ts';
import type { OpenReport, Room, Stage, StageState } from './play-state.ts';
import { invalid, slugParam, tournamentAccess } from './tournament-access.ts';

const MAX_NOTE = 500;

const ENGINE_MESSAGES: Record<EngineErrorCode, string> = {
  INVALID_CONFIG: 'Lista drużyn nie pasuje do tej fazy.',
  INVALID_RESULT: 'Ten wynik nie rozstrzyga meczu.',
  INVALID_PAIRING: 'Każda drużyna musi zagrać raz, z rywalem o tym samym bilansie.',
  INVALID_STATE: 'Tego nie da się teraz zrobić. Odśwież stronę.',
  NOT_FOUND: 'Nie ma takiego meczu lub drużyny w tej fazie.',
  DEPENDENT_STARTED: 'Od tego wyniku zależą mecze, które już ruszyły. Najpierw je zresetuj',
};

function parseMaps(value: unknown): MatchResult {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw invalid('Podaj wynik każdej mapy.');
  const maps = value.map((entry): Required<MapScore> => {
    const { map, a, b } = entry ?? {};
    if (!MAPS.includes(map)) throw invalid('Wybierz mapę z listy.');
    if (typeof a !== 'number' || typeof b !== 'number' || !isPossibleScore({ a, b })) {
      throw invalid(`Mapa ${map} nie mogła skończyć się takim wynikiem. Możliwe są np. 13:11 albo 16:14 po dogrywce.`);
    }
    return { map, a, b };
  });
  if (new Set(maps.map((entry) => entry.map)).size !== maps.length) throw invalid('Każda mapa może wystąpić tylko raz.');
  return { kind: 'played', maps };
}

function parseResult(body: unknown): MatchResult {
  const { walkover, maps } = (body ?? {}) as { walkover?: unknown; maps?: unknown };
  if (walkover === undefined) return parseMaps(maps);
  if (walkover !== 'A' && walkover !== 'B') throw invalid('Wskaż zwycięzcę walkowera.');
  return { kind: 'walkover', winner: walkover };
}

const otherSide = (side: Side): Side => (side === 'A' ? 'B' : 'A');
const updateState = (state: StageState, key: string, action: MatchAction): StageState =>
  state.format === 'swiss' ? updateSwiss(state, key, action) : updateSingleElimination(state, key, action);
const withdrawIn = (state: StageState, team: string, out: boolean): StageState =>
  state.format === 'swiss' ? setSwissWithdrawal(state, team, out) : setSingleEliminationWithdrawal(state, team, out);

interface MatchContext {
  tx: PoolConnection;
  user: User;
  tournamentId: number;
  /** Organizator albo sędzia, który nie gra w tym meczu. */
  canJudge: boolean;
  stages: Stage[];
  stage: Stage;
  state: StageState;
  match: Match;
  report: OpenReport | undefined;
  room: Room | undefined;
  mapPool: string[] | null;
  veto: Veto | null;
  moves: VetoMove[];
  /** Strona, której kapitanem jest zalogowany gracz. */
  mySide: () => Promise<Side>;
  apply: (action: MatchAction) => Promise<void>;
  log: (action: string, details?: AuditDetails) => Promise<void>;
}

export function playRouter(db: Db): Router {
  const router = Router();
  const { edit, find, findRegistration } = tournamentAccess(db);

  async function teamNames(tx: PoolConnection, ids: (string | null)[]): Promise<string[]> {
    const names: string[] = [];
    for (const id of ids) {
      const [team] = await rows<{ name: string }>(tx,
        'SELECT t.name FROM registrations r JOIN teams t ON t.id = r.team_id WHERE r.id = ?', [Number(id)]);
      if (team) names.push(team.name);
    }
    return names;
  }

  const log = (tx: PoolConnection, tournamentId: number, user: User, action: string, details: AuditDetails) =>
    audit(tx, tournamentId, user.id, action, details);

  const isJudge = async (source: Queryable, tournamentId: number, userId: number) =>
    (await rows(source, 'SELECT user_id FROM tournament_judges WHERE tournament_id = ? AND user_id = ?', [tournamentId, userId])).length > 0;

  /** Czy ktoś gra w jednej z drużyn meczu albo jest jej kapitanem. */
  const playsIn = async (tx: PoolConnection, { teamA, teamB }: Match, userId: number) => (await rows(tx, `
    SELECT r.id FROM registrations r JOIN teams t ON t.id = r.team_id
    WHERE r.id IN (?, ?) AND (t.captain_id = ? OR EXISTS (
      SELECT 1 FROM registration_players p WHERE p.registration_id = r.id AND p.user_id = ?))`,
  [Number(teamA), Number(teamB), userId, userId])).length > 0;

  /** `edit`, które tłumaczy błędy silnika i nazywa mecze blokujące zmianę. */
  async function play(...args: Parameters<typeof edit>): Promise<Tournament> {
    try {
      return await edit(...args);
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      const status = error.code.startsWith('INVALID_') && error.code !== 'INVALID_STATE' ? 400
        : error.code === 'NOT_FOUND' ? 404 : 409;
      let message = ENGINE_MESSAGES[error.code];
      if (error.code === 'DEPENDENT_STARTED') message += `: ${error.matchIds.map(matchLabel).join(', ')}.`;
      throw new HttpError(status, error.code, message);
    }
  }
  const matchLabel = (key: string) =>
    key.replace(/^r(\d+)m(\d+)$/, 'runda $1, mecz $2').replace('third', 'mecz o 3. miejsce');

  const onMatch = (req: Request, access: 'judge' | 'anyone', work: (context: MatchContext) => Promise<void>) =>
    play(req, 'anyone', async (tx, tournament, user) => {
      const isOwner = tournament.ownerId === user.id;
      const judge = isOwner || await isJudge(tx, tournament.id, user.id);
      if (access === 'judge' && !judge) {
        throw new HttpError(403, 'NOT_JUDGE', 'Mogą to zrobić tylko organizator i sędziowie tego turnieju.');
      }
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.find((candidate) => String(candidate.position) === req.params.stage);
      const state = stage?.state;
      const match = state && matchesOf(state).find((candidate) => candidate.id === req.params.key);
      if (!stage || !state || !match) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego meczu.');
      const canJudge = isOwner || (judge && !await playsIn(tx, match, user.id));
      if (access === 'judge' && !canJudge) {
        throw new HttpError(403, 'OWN_MATCH', 'Nie możesz sędziować meczu swojej drużyny.');
      }
      const report = (await openReports(tx, stage.id)).find((candidate) => candidate.matchKey === match.id);
      const moves = (await loadVetoes(tx, stage.id)).find((entry) => entry.matchKey === match.id)?.moves;
      await work({
        tx, user, stages, stage, state, match, report,
        canJudge,
        veto: vetoOf(state, match, tournament.mapPool, moves),
        moves: moves ?? [],
        room: (await loadRooms(tx, stage.id)).find((entry) => entry.matchKey === match.id),
        mapPool: tournament.mapPool,
        tournamentId: tournament.id,
        mySide: async () => {
          const captains = await rows<{ id: number }>(tx, `
            SELECT r.id FROM registrations r JOIN teams t ON t.id = r.team_id
            WHERE r.tournament_id = ? AND t.captain_id = ?`, [tournament.id, user.id]);
          const mine = (team: string | null) => captains.some((entry) => String(entry.id) === team);
          if (mine(match.teamA)) return 'A';
          if (mine(match.teamB)) return 'B';
          throw new HttpError(403, 'NOT_CAPTAIN', 'Tylko kapitanowie drużyn z tego meczu mogą to zrobić.');
        },
        apply: (action) => saveState(tx, tournament.id, stages, stage, updateState(state, match.id, action)),
        log: async (action, details = {}) => {
          await log(tx, tournament.id, user, action, {
            stage: stage.position, match: match.id, teams: await teamNames(tx, [match.teamA, match.teamB]), ...details,
          });
        },
      });
    }, 'play');

  const MATCH = '/tournaments/:slug/stages/:stage/matches/:key';

  router.post('/tournaments/:slug/start', async (req, res) => {
    res.json(await play(req, 'owner', async (tx, tournament, user) => {
      if (tournament.status !== 'published') {
        throw new HttpError(409, 'NOT_PUBLISHED', 'Najpierw opublikuj turniej.');
      }
      const stages = await loadStages(tx, tournament.id);
      const accepted = await rows<{ id: number }>(tx, `
        SELECT id FROM registrations WHERE tournament_id = ? AND status = 'accepted' ORDER BY seed, id`, [tournament.id]);
      const [first] = stages;
      if (!first || !allowsTeamCount(stages.map((stage) => stage.config), accepted.length)) {
        throw new HttpError(409, 'WRONG_TEAM_COUNT', `Przy ${accepted.length} przyjętych drużynach ten format nie ruszy.`);
      }
      const players = await rows<{ userId: number }>(tx, `
        SELECT p.user_id AS userId FROM registration_players p JOIN registrations r ON r.id = p.registration_id
        WHERE r.tournament_id = ? AND r.status = 'accepted'`, [tournament.id]);
      await assertNotBanned(tx, players.map((player) => player.userId));
      const teams = accepted.map(({ id }) => String(id));
      const state = first.config.format === 'swiss'
        ? createSwiss({ ...first.config, teams }) : createSingleElimination({ ...first.config, teams });
      await run(tx, `DELETE p FROM registration_players p JOIN registrations r ON r.id = p.registration_id
        WHERE r.tournament_id = ? AND r.status = 'pending'`, [tournament.id]);
      await run(tx, "UPDATE registrations SET status = 'rejected' WHERE tournament_id = ? AND status = 'pending'", [tournament.id]);
      await saveState(tx, tournament.id, stages, first, state);
      await log(tx, tournament.id, user, 'start', {});
    }));
  });

  router.post('/tournaments/:slug/rounds', async (req, res) => {
    const pairs: unknown = req.body?.pairs;
    const isPair = (pair: unknown): pair is [number, number] =>
      Array.isArray(pair) && pair.length === 2 && pair.every(Number.isInteger);
    if (!Array.isArray(pairs) || !pairs.every(isPair)) throw invalid('Nieprawidłowa lista par.');
    const scheduledAt = req.body.scheduledAt == null ? null : dateValue(req.body.scheduledAt);
    res.json(await play(req, 'owner', async (tx, tournament, user) => {
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.find((candidate) => candidate.state?.format === 'swiss');
      if (stage?.state?.format !== 'swiss') throw new HttpError(409, 'NOT_SWISS', 'W tym turnieju nie ma fazy Swiss.');
      const state = publishSwissRound(stage.state, pairs.map(([a, b]): Pairing => [String(a), String(b)]));
      await saveState(tx, tournament.id, stages, stage, state);
      const round = state.rounds.length;
      if (scheduledAt) {
        for (const match of matchesOf(state).filter((candidate) => candidate.round === round)) {
          await run(tx, 'INSERT INTO match_schedule (stage_id, match_key, scheduled_at) VALUES (?, ?, ?)',
            [stage.id, match.id, scheduledAt]);
        }
      }
      await log(tx, tournament.id, user, 'publish_round', { stage: stage.position, round });
    }, 'play'));
  });

  router.post('/tournaments/:slug/playoffs', async (req, res) => {
    const order: unknown = req.body?.registrationIds;
    if (!Array.isArray(order) || !order.every(Number.isInteger)) throw invalid('Nieprawidłowa kolejność drużyn.');
    res.json(await play(req, 'owner', async (tx, tournament, user) => {
      const stages = await loadStages(tx, tournament.id);
      const [swiss, playoffs] = stages;
      if (swiss?.state?.format !== 'swiss' || playoffs?.config.format !== 'single_elimination' || playoffs.state) {
        throw new HttpError(409, 'NO_PLAYOFFS', 'Nie ma teraz playoffów do rozpoczęcia.');
      }
      const state = createPlayoffs(swiss.state, { ...playoffs.config, teams: order.map(String) });
      await saveState(tx, tournament.id, stages, playoffs, state);
      await log(tx, tournament.id, user, 'start_playoffs', { stage: playoffs.position });
    }, 'play'));
  });

  router.put('/tournaments/:slug/registrations/:registrationId/withdrawal', async (req, res) => {
    const withdrawn: unknown = req.body?.withdrawn;
    if (typeof withdrawn !== 'boolean') throw invalid('Nieznana decyzja.');
    res.json(await play(req, 'owner', async (tx, tournament, user) => {
      const registration = await findRegistration(tx, req, tournament.id);
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.findLast((candidate) => candidate.state !== null)!;
      const team = String(registration.id);
      await saveState(tx, tournament.id, stages, stage, withdrawIn(stage.state!, team, withdrawn));
      await log(tx, tournament.id, user, withdrawn ? 'withdraw' : 'restore', { teams: await teamNames(tx, [team]) });
    }, 'play'));
  });

  // Po resecie i po zmianie veta drużyny potwierdzają gotowość od nowa.
  const clearReady = (tx: PoolConnection, stage: Stage, match: Match) =>
    run(tx, 'UPDATE match_rooms SET ready_a = FALSE, ready_b = FALSE WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);

  /** Dopisuje dane do meczu, w którym znamy już obie drużyny i który się nie skończył. */
  async function saveRoom({ tx, stage, match }: MatchContext, values: Record<string, string | number | boolean | null>) {
    if (match.status !== 'ready' && match.status !== 'live') {
      throw new HttpError(409, 'INVALID_STATE', 'W tym meczu nie można tego teraz zmienić.');
    }
    // Nazwy kolumn pochodzą tylko z kodu poniżej.
    const columns = Object.keys(values);
    await run(tx, `INSERT INTO match_rooms (stage_id, match_key, team_a, team_b, ${columns.join(', ')})
      VALUES (?, ?, ?, ?, ${columns.map(() => '?').join(', ')})
      ON DUPLICATE KEY UPDATE ${columns.map((column) => `${column} = VALUES(${column})`).join(', ')}`,
    [stage.id, match.id, Number(match.teamA), Number(match.teamB), ...Object.values(values)]);
  }

  // Gdy obie drużyny są gotowe, mecz rusza.
  router.put(`${MATCH}/ready`, async (req, res) => {
    const ready: unknown = req.body?.ready;
    if (typeof ready !== 'boolean') throw invalid('Nieznana decyzja.');
    res.json(await onMatch(req, 'anyone', async (context) => {
      const { match, veto, room, mySide, apply } = context;
      const side = await mySide();
      if (match.status !== 'ready') throw new HttpError(409, 'INVALID_STATE', 'Ten mecz już ruszył albo jeszcze nie może się zacząć.');
      if (veto?.next) throw new HttpError(409, 'VETO_PENDING', 'Najpierw dokończcie veto map.');
      await saveRoom(context, { [side === 'A' ? 'ready_a' : 'ready_b']: ready });
      if (ready && (side === 'A' ? room?.readyB : room?.readyA) === 1) {
        await apply({ type: 'start' });
        await context.log('match_start');
      }
    }));
  });

  router.put(`${MATCH}/room`, async (req, res) => {
    const address = textField(req, 'address');
    const password = textField(req, 'password');
    // Gracze wklejają to do konsoli gry, więc żadnych cudzysłowów, średników ani spacji.
    if (address && !/^[A-Za-z0-9.-]{1,110}(:\d{1,5})?$/.test(address)) throw invalid('Adres serwera to np. 203.0.113.7:27015.');
    if (!/^[A-Za-z0-9_.!@#%*+=-]{0,64}$/.test(password)) throw invalid('Hasło serwera: do 64 znaków, bez spacji, cudzysłowów i średników.');
    if (password && !address) throw invalid('Podaj też adres serwera.');
    const streamUrl = streamField(req);
    res.json(await onMatch(req, 'judge', (context) => saveRoom(context, {
      server_address: address || null, server_password: password || null, stream_url: streamUrl,
    })));
  });

  router.post(`${MATCH}/call`, async (req, res) => {
    const note = textField(req, 'note');
    if (!note || note.length > MAX_NOTE) throw invalid(`Napisz, co się dzieje (do ${MAX_NOTE} znaków).`);
    res.status(201).json(await onMatch(req, 'anyone', async (context) => {
      const side = await context.mySide();
      if (context.room?.callSide) throw new HttpError(409, 'ALREADY_CALLED', 'Sędzia jest już wezwany do tego meczu.');
      await saveRoom(context, { call_side: side, call_by: context.user.id, call_note: note });
      await context.log('call_judge');
    }));
  });

  // Zamyka sędzia, gdy pomógł, albo kapitan, który wezwał.
  router.delete(`${MATCH}/call`, async (req, res) => {
    res.json(await onMatch(req, 'anyone', async (context) => {
      if (!context.canJudge && await context.mySide() !== context.room?.callSide) {
        throw new HttpError(403, 'NOT_YOUR_CALL', 'Wezwanie zamyka sędzia albo drużyna, która go wezwała.');
      }
      if (!context.room?.callSide) return;
      await saveRoom(context, { call_side: null, call_by: null, call_note: null });
      await context.log('call_done');
    }));
  });

  const describeStep = ({ type, map, start }: Veto['steps'][number]) =>
    ({ ban: `ban ${map}`, pick: `wybór ${map}`, side: `${map}: start w ${start}` })[type];

  /** `step` to liczba ruchów, które widział gracz. Chroni przed podwójnym kliknięciem i starą stroną. */
  function currentVeto(req: Request, { veto, moves, match }: MatchContext): Veto {
    if (!veto || match.status !== 'ready') {
      throw new HttpError(409, 'NO_VETO', 'W tym meczu nie można teraz zmieniać veta.');
    }
    if (req.body?.step !== moves.length) {
      throw new HttpError(409, 'VETO_OUTDATED', 'Veto poszło już dalej. Sprawdź, co się zmieniło, i spróbuj jeszcze raz.');
    }
    return veto;
  }
  async function saveMoves({ tx, stage, match }: MatchContext, moves: VetoMove[]) {
    await clearReady(tx, stage, match);
    if (moves.length === 0) {
      await run(tx, 'DELETE FROM match_vetoes WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);
    } else {
      await run(tx, 'REPLACE INTO match_vetoes (stage_id, match_key, team_a, team_b, moves) VALUES (?, ?, ?, ?, ?)',
        [stage.id, match.id, Number(match.teamA), Number(match.teamB), JSON.stringify(moves)]);
    }
  }

  // Rusza się kapitan, na którego kolej. Organizator i sędzia mogą to zrobić za każdego z nich.
  router.post(`${MATCH}/veto`, async (req, res) => {
    const move: unknown = req.body?.move;
    if (typeof move !== 'string') throw invalid('Wybierz mapę albo stronę.');
    res.json(await onMatch(req, 'anyone', async (context) => {
      const { canJudge, mySide, state, match, moves, mapPool } = context;
      const side = canJudge ? null : await mySide();
      const { next, available } = currentVeto(req, context);
      if (!next) throw new HttpError(409, 'VETO_DONE', 'Veto w tym meczu już się skończyło.');
      if (side && side !== next.team) throw new HttpError(403, 'NOT_YOUR_TURN', 'Teraz ruch ma drużyna rywali.');
      const updated = [...moves, move];
      const veto = vetoOf(state, match, mapPool, updated);
      if (!veto) throw invalid(next.type === 'side' ? 'Wybierz CT albo T.' : `Wybierz jedną z map: ${available.join(', ')}.`);
      await saveMoves(context, updated);
      if (canJudge) await context.log('veto', { note: describeStep(veto.steps.at(-1)!) });
    }));
  });

  // `keep`: ile ruchów zostaje; 0 zaczyna veto od nowa.
  router.post(`${MATCH}/veto/undo`, async (req, res) => {
    const keep: unknown = req.body?.keep;
    res.json(await onMatch(req, 'judge', async (context) => {
      const { steps } = currentVeto(req, context);
      if (typeof keep !== 'number' || !Number.isInteger(keep) || keep < 0 || keep >= steps.length) {
        throw invalid('Nie ma czego cofnąć.');
      }
      await saveMoves(context, context.moves.slice(0, keep));
      await context.log('veto_undo', { note: steps.slice(keep).map(describeStep).join(', ') });
    }));
  });

  router.put(`${MATCH}/schedule`, async (req, res) => {
    const scheduledAt = req.body?.scheduledAt === null ? null : dateValue(req.body?.scheduledAt);
    res.json(await onMatch(req, 'judge', async ({ tx, stage, match }) => {
      if (scheduledAt) {
        await run(tx, 'REPLACE INTO match_schedule (stage_id, match_key, scheduled_at) VALUES (?, ?, ?)',
          [stage.id, match.id, scheduledAt]);
      } else {
        await run(tx, 'DELETE FROM match_schedule WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);
      }
    }));
  });

  // Decyzja organizatora: wpisuje, rozstrzyga spór albo koryguje.
  router.put(`${MATCH}/result`, async (req, res) => {
    const result = parseResult(req.body);
    res.json(await onMatch(req, 'judge', async ({ match, apply, log: record }) => {
      await apply({ type: match.status === 'finished' ? 'correct' : 'report', result });
      await record('result', { before: match.result, after: result });
    }));
  });

  router.post(`${MATCH}/reset`, async (req, res) => {
    res.json(await onMatch(req, 'judge', async ({ tx, stage, match, apply, log: record }) => {
      await apply({ type: 'reset' });
      await clearReady(tx, stage, match);
      await record('reset', { before: match.result });
    }));
  });

  router.post(`${MATCH}/reports`, async (req, res) => {
    const result = parseMaps(req.body?.maps);
    res.status(201).json(await onMatch(req, 'anyone', async ({
      tx, user, stage, match, report, veto, mySide, apply, log: record,
    }) => {
      const side = await mySide();
      if (match.status !== 'ready' && match.status !== 'live') {
        throw new HttpError(409, 'INVALID_STATE', 'Do tego meczu nie można teraz zgłosić wyniku.');
      }
      if (report?.status === 'disputed') {
        throw new HttpError(409, 'DISPUTED', 'Wynik jest sporny. Rozstrzygnie go organizator.');
      }
      if (report && report.side !== side) {
        throw new HttpError(409, 'ALREADY_REPORTED', 'Rywal zgłosił już wynik. Potwierdź go albo zgłoś spór.');
      }
      if (veto?.next) throw new HttpError(409, 'VETO_PENDING', 'Najpierw dokończcie veto map.');
      if (veto && result.kind === 'played' && result.maps.some((entry, index) => entry.map !== veto.maps[index]?.map)) {
        throw invalid('Mapy muszą się zgadzać z vetem.');
      }
      winningSide(result, match.bestOf);
      if (report) await run(tx, "UPDATE result_reports SET status = 'superseded' WHERE id = ?", [report.id]);
      // Zgłoszenie znaczy, że mecz się odbył, więc od tej chwili blokuje korekty wcześniejszych.
      if (match.status === 'ready') await apply({ type: 'start' });
      await run(tx, `INSERT INTO result_reports (stage_id, match_key, side, reported_by, result)
        VALUES (?, ?, ?, ?, ?)`, [stage.id, match.id, side, user.id, JSON.stringify(result)]);
      await record('report', { after: result });
    }));
  });

  /** Zgłoszenie, na które ma odpowiedzieć rywal; id chroni przed potwierdzeniem niewidzianej zmiany. */
  async function rivalReport(req: Request, { report, mySide }: MatchContext): Promise<OpenReport> {
    const side = await mySide();
    if (!report || report.id !== req.body?.reportId || report.status !== 'pending') {
      throw new HttpError(409, 'REPORT_OUTDATED', 'To zgłoszenie jest nieaktualne. Odśwież stronę.');
    }
    if (report.side !== otherSide(side)) {
      throw new HttpError(403, 'OWN_REPORT', 'Na zgłoszenie musi odpowiedzieć kapitan rywali.');
    }
    return report;
  }

  router.post(`${MATCH}/confirm`, async (req, res) => {
    res.json(await onMatch(req, 'anyone', async (context) => {
      const report = await rivalReport(req, context);
      await run(context.tx, "UPDATE result_reports SET status = 'confirmed' WHERE id = ?", [report.id]);
      await context.apply({ type: 'report', result: report.result });
      await context.log('confirm', { after: report.result });
    }));
  });

  router.post(`${MATCH}/dispute`, async (req, res) => {
    const note = textField(req, 'note');
    if (!note || note.length > MAX_NOTE) throw invalid(`Napisz, co się nie zgadza (do ${MAX_NOTE} znaków).`);
    res.json(await onMatch(req, 'anyone', async (context) => {
      const report = await rivalReport(req, context);
      await run(context.tx, "UPDATE result_reports SET status = 'disputed', note = ? WHERE id = ?", [note, report.id]);
      await context.log('dispute', { before: report.result, note });
    }));
  });

  router.get('/tournaments/:slug/history', async (req, res) => {
    const user = await currentUser(db, req);
    const tournament = await find(db, slugParam(req), user);
    if (!user || (tournament.ownerId !== user.id && !await isJudge(db, tournament.id, user.id))) {
      throw new HttpError(403, 'NOT_JUDGE', 'Historię widzą tylko organizator i sędziowie tego turnieju.');
    }
    const found = await rows<{ id: number; actor: string; action: string; details: AuditDetails; createdAt: Date }>(db, `
      SELECT a.id, u.nick AS actor, a.action, a.details, a.created_at AS createdAt
      FROM audit_log a JOIN users u ON u.id = a.actor_id
      WHERE a.tournament_id = ? ORDER BY a.id DESC LIMIT 200`, [tournament.id]);
    const entries = found.map((entry) => ({ ...entry, details: fromJson(entry.details) }));
    const ids = [...new Set(entries.flatMap(({ details }) => details.playerIds ?? []))];
    const people = ids.length === 0 ? [] : await rows<{ id: number; nick: string }>(db,
      `SELECT id, nick FROM users WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
    res.json(entries.map(({ details: { playerIds, ...details }, ...entry }): HistoryEntry => ({
      ...entry,
      createdAt: entry.createdAt.toISOString(),
      details: playerIds
        ? { ...details, players: playerIds.map((id) => people.find((person) => person.id === id)?.nick ?? DELETED_NICK) }
        : details,
    })));
  });

  return router;
}
