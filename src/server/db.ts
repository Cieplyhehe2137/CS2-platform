import { readdir, readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import type { Pool, PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';

export type Db = Pool;
/** Pula albo połączenie w transakcji. */
export type Queryable = Pool | PoolConnection;
type Param = string | number | boolean | Buffer | Date | null;

export const createDb = (url: string): Db => mysql.createPool({ uri: url, timezone: 'Z' });

export async function rows<T>(db: Queryable, sql: string, params: Param[] = []): Promise<T[]> {
  const [result] = await db.execute<RowDataPacket[]>(sql, params);
  return result as T[];
}

export async function run(db: Queryable, sql: string, params: Param[] = []): Promise<ResultSetHeader> {
  const [result] = await db.execute<ResultSetHeader>(sql, params);
  return result;
}

export async function transaction<T>(db: Db, work: (tx: PoolConnection) => Promise<T>): Promise<T> {
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export const isDuplicate = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ER_DUP_ENTRY';

const MIGRATIONS = new URL('../../migrations/', import.meta.url);

/** Zwraca nazwy wykonanych plików. MySQL nie cofa DDL, więc jeden plik to jedna mała zmiana. */
export async function migrate(url: string): Promise<string[]> {
  const connection = await mysql.createConnection({ uri: url, multipleStatements: true });
  try {
    const [[lock]] = await connection.query<RowDataPacket[]>(
      "SELECT GET_LOCK(CONCAT(DATABASE(), ':migrate'), 10) AS ok",
    );
    if (lock?.ok !== 1) throw new Error('Inna migracja jest w toku');
    await connection.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name VARCHAR(100) NOT NULL PRIMARY KEY,
      applied_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP())
    )`);
    const [done] = await connection.query<RowDataPacket[]>('SELECT name FROM schema_migrations');
    const applied = new Set(done.map((row) => row.name as string));
    const pending = (await readdir(MIGRATIONS))
      .filter((name) => name.endsWith('.sql') && !applied.has(name))
      .sort();
    for (const name of pending) {
      await connection.query(await readFile(new URL(name, MIGRATIONS), 'utf8'));
      await connection.query('INSERT INTO schema_migrations (name) VALUES (?)', [name]);
    }
    return pending;
  } finally {
    await connection.end();
  }
}
