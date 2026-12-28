import { Router } from 'express';
import { DELETED_NICK } from '../shared/api.ts';
import type { Request } from 'express';
import { arrangeTeams, createNextStage, isBracket, publishSwissRound, winningSide } from '../engine/index.ts';
import type { MapScore, Match, MatchResult, Pairing, Side } from '../engine/index.ts';
import { isPossibleScore, MAPS } from '../shared/cs2.ts';
import type { HistoryEntry } from '../shared/play.ts';
import { assertNotBanned } from './admin.ts';
import type { AuditDetails } from './audit.ts';
import { allowsTeamCount, splitByStage } from '../shared/tournament.ts';
import type { Veto, VetoMove } from '../shared/veto.ts';
import { currentUser } from './auth.ts';
import { fromJson, rows, run } from './db.ts';
import type { Db } from './db.ts';
import { dateValue, HttpError, streamField, textField } from './http.ts';
import { clearReady, MATCH, matchAccess, saveRoom, setSchedule, teamNames } from './match-access.ts';
import type { MatchContext } from './match-access.ts';
import { discordDate, notify, tellDiscord } from './notify.ts';
import { createStage, loadGames, loadStages, matchesOf, saveState, vetoOf, withdrawIn } from './play-state.ts';
import type { OpenReport } from './play-state.ts';
import { deleteStats } from './player-stats.ts';
import { invalid, slugParam, tournamentAccess } from './tournament-access.ts';

const MAX_NOTE = 500;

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
const rivalOf = ({ teamA, teamB }: Match, side: Side) => Number(side === 'A' ? teamB : teamA);

export function playRouter(db: Db): Router {
  const router = Router();
  const { find, findRegistration } = tournamentAccess(db);
  const { play, onMatch, isJudge, log } = matchAccess(db);

  router.post('/tournaments/:slug/start', async (req, res) => {
    res.json(await play(req, 'organizer', async (tx, tournament, user) => {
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
      const state = createStage(first.config, splitByStage(stages.map((stage) => stage.config), accepted.map(({ id }) => String(id)))[0]!);
      await run(tx, `DELETE p FROM registration_players p JOIN registrations r ON r.id = p.registration_id
        WHERE r.tournament_id = ? AND r.status = 'pending'`, [tournament.id]);
      const pending = await rows<{ id: number }>(tx,
        "SELECT id FROM registrations WHERE tournament_id = ? AND status = 'pending'", [tournament.id]);
      await run(tx, "UPDATE registrations SET status = 'rejected' WHERE tournament_id = ? AND status = 'pending'", [tournament.id]);
      for (const { id } of pending) await notify(tx, tournament.id, 'rejected', { captains: [id] }, { team: id });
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
    res.json(await play(req, 'organizer', async (tx, tournament, user) => {
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.findLast((candidate) => candidate.state !== null);
      if (stage?.state?.format !== 'swiss') throw new HttpError(409, 'NOT_SWISS', 'Nie trwa teraz faza Swiss.');
      const state = publishSwissRound(stage.state, pairs.map(([a, b]): Pairing => [String(a), String(b)]));
      await saveState(tx, tournament.id, stages, stage, state);
      const round = state.rounds.length;
      if (scheduledAt) {
        for (const match of matchesOf(state).filter((candidate) => candidate.round === round)) {
          await run(tx, 'INSERT INTO match_schedule (stage_id, match_key, scheduled_at) VALUES (?, ?, ?)',
            [stage.id, match.id, scheduledAt]);
        }
        await tellDiscord(tx, tournament.id, `Termin rundy ${round}: ${discordDate(scheduledAt)}`);
      }
      await log(tx, tournament.id, user, 'publish_round', { stage: stage.position, round });
    }, 'play'));
  });

  // Kolejność drużyn to rozstawienie następnej fazy.
  router.post('/tournaments/:slug/next-stage', async (req, res) => {
    const order: unknown = req.body?.registrationIds;
    if (!Array.isArray(order) || !order.every(Number.isInteger)) throw invalid('Nieprawidłowa kolejność drużyn.');
    res.json(await play(req, 'organizer', async (tx, tournament, user) => {
      const stages = await loadStages(tx, tournament.id);
      const index = stages.findLastIndex((stage) => stage.state !== null);
      const current = stages[index]?.state;
      const next = stages[index + 1];
      if (!current || isBracket(current) || !next) {
        throw new HttpError(409, 'NO_NEXT_STAGE', 'Nie ma teraz fazy do rozpoczęcia.');
      }
      const state = createNextStage(current, next.config, (teams) => createStage(next.config, teams), order.map(String), next.joiners);
      await saveState(tx, tournament.id, stages, next, state);
      await log(tx, tournament.id, user, 'start_stage', { stage: next.position });
    }, 'play'));
  });

  // `from` to kolejność, którą widział organizator. Chroni przed starą stroną i podwójnym kliknięciem.
  router.put('/tournaments/:slug/arrangement', async (req, res) => {
    const isOrder = (value: unknown): value is number[] => Array.isArray(value) && value.every(Number.isInteger);
    const { stage: position, from, to } = req.body ?? {};
    if (!isOrder(from) || !isOrder(to)) throw invalid('Nieprawidłowa kolejność drużyn.');
    res.json(await play(req, 'organizer', async (tx, tournament, user) => {
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.findLast((candidate) => candidate.state !== null)!;
      const before = stage.state!;
      if (before.format === 'swiss') throw new HttpError(409, 'NOT_ARRANGEABLE', 'W Swiss pary ustawiasz przy publikacji rundy.');
      if (stage.position !== position || before.teams.join() !== from.join()) {
        throw new HttpError(409, 'PAIRS_OUTDATED', 'Pary zmieniły się w międzyczasie. Sprawdź je i spróbuj jeszcze raz.');
      }
      const state = arrangeTeams(before, to.map(String));
      const moved = to.filter((team, index) => team !== from[index]).map(String);
      if (moved.length === 0) return;
      const matches = new Map(matchesOf(state).map((match) => [match.id, match]));
      const loaded = (await loadGames(tx, stage.id)).some(({ matchKey, teamA, teamB }) =>
        matches.get(matchKey)?.teamA !== String(teamA) || matches.get(matchKey)?.teamB !== String(teamB));
      if (loaded) {
        throw new HttpError(409, 'GAME_LOADED', 'Mecz jednej z tych drużyn jest już wczytany na serwer CS2. Najpierw go tam zakończ.');
      }
      await saveState(tx, tournament.id, stages, stage, state);
      await log(tx, tournament.id, user, 'change_pairs', { stage: stage.position, note: (await teamNames(tx, moved)).join(', ') });
    }, 'play'));
  });

  router.put('/tournaments/:slug/registrations/:registrationId/withdrawal', async (req, res) => {
    const withdrawn: unknown = req.body?.withdrawn;
    if (typeof withdrawn !== 'boolean') throw invalid('Nieznana decyzja.');
    res.json(await play(req, 'organizer', async (tx, tournament, user) => {
      const registration = await findRegistration(tx, req, tournament.id);
      const stages = await loadStages(tx, tournament.id);
      const stage = stages.findLast((candidate) => candidate.state !== null)!;
      const team = String(registration.id);
      const waiting = stages.find(({ joiners, state }) => !state && joiners.includes(team));
      if (waiting) {
        throw new HttpError(409, 'NOT_PLAYING_YET', `Ta drużyna zaczyna od fazy ${waiting.position}. Wycofasz ją, gdy ta faza ruszy.`);
      }
      await saveState(tx, tournament.id, stages, stage, withdrawIn(stage.state!, team, withdrawn));
      await log(tx, tournament.id, user, withdrawn ? 'withdraw' : 'restore', { teams: await teamNames(tx, [team]) });
    }, 'play'));
  });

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
      await notify(context.tx, context.tournamentId, 'call', 'staff',
        { stageId: context.stage.id, match: context.match, except: context.user.id });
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
    res.json(await onMatch(req, 'judge', async ({ tx, tournamentId, user, stage, match, log: record }) => {
      await setSchedule(tx, tournamentId, user, stage, match, scheduledAt);
      await record('date_set', { scheduledAt: scheduledAt?.toISOString() ?? null });
    }));
  });

  /** Kapitanowie umawiają się tylko na mecz, który jeszcze nie ruszył, i tylko gdy organizator im na to pozwolił. */
  async function proposingSide({ match, captainDates, mySide }: MatchContext): Promise<Side> {
    const side = await mySide();
    if (!captainDates) throw new HttpError(403, 'DATES_BY_ORGANIZER', 'W tym turnieju terminy ustala organizator.');
    if (match.status !== 'ready') throw new HttpError(409, 'INVALID_STATE', 'Ten mecz już ruszył albo jeszcze nie może się zacząć.');
    return side;
  }
  const assertFuture = (date: Date) => {
    if (date.getTime() <= Date.now()) throw new HttpError(409, 'DATE_PASSED', 'Ten termin już minął. Zaproponujcie późniejszy.');
  };

  // Nowa propozycja zastępuje poprzednią, także rywala: tak odpowiada się innym terminem.
  router.put(`${MATCH}/proposal`, async (req, res) => {
    const scheduledAt = dateValue(req.body?.scheduledAt);
    res.json(await onMatch(req, 'anyone', async (context) => {
      const side = await proposingSide(context);
      assertFuture(scheduledAt);
      await saveRoom(context, { proposal_side: side, proposal_at: scheduledAt });
      await notify(context.tx, context.tournamentId, 'proposal', { captains: [rivalOf(context.match, side)] },
        { stageId: context.stage.id, match: context.match, at: scheduledAt });
    }));
  });

  router.delete(`${MATCH}/proposal`, async (req, res) => {
    res.json(await onMatch(req, 'anyone', async (context) => {
      const side = await proposingSide(context);
      if (context.room?.proposalSide !== side) throw new HttpError(409, 'PROPOSAL_OUTDATED', 'Tej propozycji już nie ma. Sprawdź, co się zmieniło.');
      await saveRoom(context, { proposal_side: null, proposal_at: null });
    }));
  });

  // `scheduledAt` to termin, który widział kapitan. Chroni przed przyjęciem innego, niż myśli.
  router.post(`${MATCH}/proposal/accept`, async (req, res) => {
    const seen = dateValue(req.body?.scheduledAt);
    res.json(await onMatch(req, 'anyone', async (context) => {
      const { tx, tournamentId, user, stage, match, room } = context;
      const side = await proposingSide(context);
      if (!room?.proposalAt || room.proposalAt.getTime() !== seen.getTime()) {
        throw new HttpError(409, 'PROPOSAL_OUTDATED', 'Propozycja się zmieniła. Sprawdź nowy termin.');
      }
      if (room.proposalSide === side) throw new HttpError(403, 'OWN_PROPOSAL', 'Na propozycję musi odpowiedzieć kapitan rywali.');
      assertFuture(room.proposalAt);
      await setSchedule(tx, tournamentId, user, stage, match, room.proposalAt);
      await context.log('date_agreed', { scheduledAt: room.proposalAt.toISOString() });
    }));
  });

  // Jeden termin dla wielu meczów naraz, np. całej kolejki.
  router.put('/tournaments/:slug/stages/:stage/schedule', async (req, res) => {
    const keys: unknown = req.body?.matches;
    if (!Array.isArray(keys) || keys.length === 0) throw invalid('Wybierz mecze.');
    const scheduledAt = dateValue(req.body.scheduledAt);
    res.json(await play(req, 'organizer', async (tx, tournament, user) => {
      const stage = (await loadStages(tx, tournament.id)).find(({ position }) => String(position) === req.params.stage);
      const chosen = stage?.state ? matchesOf(stage.state).filter(({ id }) => keys.includes(id)) : [];
      if (!stage || chosen.length !== new Set(keys).size) throw new HttpError(404, 'NOT_FOUND', 'Nie ma takiego meczu.');
      if (chosen.some(({ status }) => status !== 'ready' && status !== 'waiting')) {
        throw new HttpError(409, 'INVALID_STATE', 'Część tych meczów już ruszyła. Sprawdź listę i spróbuj jeszcze raz.');
      }
      for (const match of chosen) await setSchedule(tx, tournament.id, user, stage, match, scheduledAt);
      await log(tx, tournament.id, user, 'dates_set', {
        stage: stage.position, scheduledAt: scheduledAt.toISOString(), note: `meczów: ${chosen.length}`,
      });
    }, 'play'));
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
      // Zdarzenia z serwera nie mogą już wpisać wyniku, który sędzia właśnie skasował.
      await run(tx, 'DELETE FROM server_matches WHERE stage_id = ? AND match_key = ?', [stage.id, match.id]);
      await deleteStats(tx, stage.id, match.id);
      await record('reset', { before: match.result });
    }));
  });

  router.post(`${MATCH}/reports`, async (req, res) => {
    const result = parseMaps(req.body?.maps);
    res.status(201).json(await onMatch(req, 'anyone', async ({
      tx, tournamentId, user, stage, match, report, veto, mySide, apply, log: record,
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
      await notify(tx, tournamentId, 'report', { captains: [rivalOf(match, side)] }, { stageId: stage.id, match });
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
      await notify(context.tx, context.tournamentId, 'dispute', 'staff',
        { stageId: context.stage.id, match: context.match, except: context.user.id });
    }));
  });

  router.get('/tournaments/:slug/history', async (req, res) => {
    const user = await currentUser(db, req);
    const tournament = await find(db, slugParam(req), user);
    if (!user || (!tournament.organizerIds.includes(user.id) && !await isJudge(db, tournament.id, user.id))) {
      throw new HttpError(403, 'NOT_JUDGE', 'Historię widzą tylko organizator i sędziowie tego turnieju.');
    }
    const found = await rows<{ id: number; actor: string; action: string; details: AuditDetails; createdAt: Date }>(db, `
      SELECT a.id, IF(a.action LIKE 'auto\\_%', 'Serwer CS2', u.nick) AS actor, a.action, a.details, a.created_at AS createdAt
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
