import type { PoolConnection } from 'mysql2/promise';
import { CHECK_IN_MINUTES } from '../shared/tournament.ts';
import type { Config } from './config.ts';
import { rows, run, transaction } from './db.ts';
import type { Db } from './db.ts';
import { flushDiscord } from './discord.ts';
import { boldNames, discordDate, notify, tellDiscord } from './notify.ts';
import { loadStages, matchesOf } from './play-state.ts';

const TURN_MS = 15_000;
const SOON_MINUTES = 60;
const UNCONFIRMED_MINUTES = 60;
const KEEP_DAYS = 30;

/** Jedno przypomnienie: blokuje turniej, a `false` z `work` znaczy, że jeszcze nie pora. */
async function once(db: Db, tournamentId: number, ref: string, work: (tx: PoolConnection) => Promise<boolean>) {
  await transaction(db, async (tx) => {
    await rows(tx, 'SELECT id FROM tournaments WHERE id = ? FOR UPDATE', [tournamentId]);
    if ((await rows(tx, 'SELECT ref FROM reminders WHERE ref = ?', [ref])).length > 0) return;
    if (await work(tx)) await run(tx, 'INSERT INTO reminders (ref, tournament_id) VALUES (?, ?)', [ref, tournamentId]);
  });
}

async function remindMatches(db: Db) {
  const soon = await rows<{ tournamentId: number; stageId: number; matchKey: string; at: Date; ref: string }>(db, `
    SELECT * FROM (
      SELECT s.tournament_id AS tournamentId, m.stage_id AS stageId, m.match_key AS matchKey, m.scheduled_at AS at,
             CONCAT('soon/', m.stage_id, '/', m.match_key, '/', DATE_FORMAT(m.scheduled_at, '%Y%m%d%H%i')) AS ref
      FROM match_schedule m JOIN stages s ON s.id = m.stage_id JOIN tournaments t ON t.id = s.tournament_id
      WHERE t.status = 'running' AND m.scheduled_at > UTC_TIMESTAMP()
        AND m.scheduled_at <= UTC_TIMESTAMP() + INTERVAL ${SOON_MINUTES} MINUTE) d
    WHERE NOT EXISTS (SELECT 1 FROM reminders r WHERE r.ref = CONVERT(d.ref USING ascii) COLLATE ascii_bin)`);
  for (const { tournamentId, stageId, matchKey, at, ref } of soon) {
    await once(db, tournamentId, ref, async (tx) => {
      const [scheduled] = await rows<{ at: Date }>(tx,
        'SELECT scheduled_at AS at FROM match_schedule WHERE stage_id = ? AND match_key = ?', [stageId, matchKey]);
      const state = (await loadStages(tx, tournamentId)).find((stage) => stage.id === stageId)?.state;
      const match = state && matchesOf(state).find((entry) => entry.id === matchKey);
      if (match?.status !== 'ready' || scheduled?.at.getTime() !== at.getTime()) return false;
      await notify(tx, tournamentId, 'soon', { squads: [Number(match.teamA), Number(match.teamB)] }, { stageId, match, at });
      const name = await boldNames(tx, tournamentId);
      await tellDiscord(tx, tournamentId, `Zaraz grają: ${name(match.teamA)} – ${name(match.teamB)}, ${discordDate(at, 'R')}`);
      return true;
    });
  }
}

async function remindResults(db: Db) {
  const pending = await rows<{ id: number; tournamentId: number; stageId: number; matchKey: string; side: 'A' | 'B' }>(db, `
    SELECT p.id, s.tournament_id AS tournamentId, p.stage_id AS stageId, p.match_key AS matchKey, p.side
    FROM result_reports p JOIN stages s ON s.id = p.stage_id
    WHERE p.status = 'pending' AND p.created_at < UTC_TIMESTAMP() - INTERVAL ${UNCONFIRMED_MINUTES} MINUTE
      AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.ref = CONVERT(CONCAT('result/', p.id) USING ascii) COLLATE ascii_bin)`);
  for (const { id, tournamentId, stageId, matchKey, side } of pending) {
    await once(db, tournamentId, `result/${id}`, async (tx) => {
      const [open] = await rows(tx, "SELECT id FROM result_reports WHERE id = ? AND status = 'pending'", [id]);
      const state = (await loadStages(tx, tournamentId)).find((stage) => stage.id === stageId)?.state;
      const match = open && state ? matchesOf(state).find((entry) => entry.id === matchKey) : undefined;
      if (!match) return false;
      await notify(tx, tournamentId, 'report_reminder', { captains: [Number(side === 'A' ? match.teamB : match.teamA)] }, { stageId, match });
      return true;
    });
  }
}

async function remindCheckIn(db: Db) {
  const starting = await rows<{ id: number; startsAt: Date }>(db, `
    SELECT id, starts_at AS startsAt FROM tournaments
    WHERE status = 'published' AND starts_at > UTC_TIMESTAMP() AND starts_at <= UTC_TIMESTAMP() + INTERVAL ${CHECK_IN_MINUTES} MINUTE`);
  for (const { id, startsAt } of starting) {
    await once(db, id, `check_in/${id}/${startsAt.getTime()}`, async (tx) => {
      const absent = await rows<{ id: number }>(tx,
        "SELECT id FROM registrations WHERE tournament_id = ? AND status = 'accepted' AND checked_in_at IS NULL", [id]);
      await notify(tx, id, 'check_in', { captains: absent.map((entry) => entry.id) }, { at: startsAt });
      await tellDiscord(tx, id, `Start ${discordDate(startsAt, 'R')}. Kapitanowie, potwierdźcie obecność na stronie turnieju.`);
      return true;
    });
  }
}

/** Jedna tura: przypomnienia, wysyłka na Discorda i sprzątanie. Przy kilku procesach robi ją tylko jeden naraz. */
export async function runTurn(db: Db, config: Config, fetchFn: typeof fetch = fetch): Promise<void> {
  const connection = await db.getConnection();
  try {
    const [lock] = await rows<{ ok: number }>(connection, "SELECT GET_LOCK(CONCAT(DATABASE(), ':notify'), 0) AS ok");
    if (lock?.ok !== 1) return;
    try {
      await remindMatches(db);
      await remindResults(db);
      await remindCheckIn(db);
      await flushDiscord(db, config, fetchFn);
      await run(db, `DELETE FROM notifications WHERE created_at < UTC_TIMESTAMP() - INTERVAL ${KEEP_DAYS} DAY`);
    } finally {
      await rows(connection, "SELECT RELEASE_LOCK(CONCAT(DATABASE(), ':notify')) AS ok");
    }
  } finally {
    connection.release();
  }
}

export function startReminders(db: Db, config: Config): void {
  const turn = async () => {
    try {
      await runTurn(db, config);
    } catch (error) {
      console.error('Powiadomienia: tura nie powiodła się', error);
    }
    setTimeout(turn, TURN_MS).unref();
  };
  void turn();
}
