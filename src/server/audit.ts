import type { PoolConnection } from 'mysql2/promise';
import type { HistoryEntry } from '../shared/play.ts';
import { run } from './db.ts';

/**
 * Graczy zapisujemy jako `playerIds`, nigdy z nicku: historia zostaje po usunięciu konta,
 * a nick ma wtedy zniknąć.
 */
export type AuditDetails = Omit<HistoryEntry['details'], 'players'> & { playerIds?: number[] };

export const audit = (tx: PoolConnection, tournamentId: number, actorId: number, action: string, details: AuditDetails) =>
  run(tx, 'INSERT INTO audit_log (tournament_id, actor_id, action, details) VALUES (?, ?, ?, ?)',
    [tournamentId, actorId, action, JSON.stringify(details)]);
