import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { connect } from 'node:net';
import { once } from 'node:events';
import mysql from 'mysql2/promise';
import type { RowDataPacket } from 'mysql2/promise';
import { loadConfig } from './config.ts';

/**
 * `npm run check`: sprawdza na serwerze wszystko, czego strona potrzebuje do działania. Niczego nie zmienia.
 * `npm run check adres:port` sprawdza też, czy hosting wypuszcza połączenia do serwera CS2.
 */
const TIMEOUT_MS = 10_000;
const SLOW_DB_MS = 10;
/** Znany publiczny profil, tylko do sprawdzenia klucza. */
const ANY_STEAM_ID = '76561197960435530';

let failed = false;
const ok = (text: string) => console.log(`  ok     ${text}`);
const warn = (text: string) => console.log(`  uwaga  ${text}`);
const bad = (text: string) => {
  failed = true;
  console.log(`  BŁĄD   ${text}`);
};
/** Tylko kod albo nazwa: treść błędu może zawierać hasło lub klucz. */
const reason = (error: unknown) => {
  const { code, cause, name } = error as { code?: string; cause?: { code?: string }; name?: string };
  return code ?? cause?.code ?? name ?? 'nieznany błąd';
};
const get = (url: string) => fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS), redirect: 'manual' });

function readConfig() {
  try {
    return loadConfig(process.env);
  } catch (error) {
    bad(`Ustawienia: ${error instanceof TypeError ? 'APP_URL nie jest adresem' : (error as Error).message}`);
    return null;
  }
}

async function checkDatabase(url: string) {
  let connection;
  try {
    connection = await mysql.createConnection({ uri: url, connectTimeout: TIMEOUT_MS });
  } catch (error) {
    return bad(`Baza: brak połączenia (${reason(error)}). Znaki specjalne w haśle muszą być zakodowane, np. @ to %40`);
  }
  try {
    const [[info]] = await connection.query<RowDataPacket[]>('SELECT VERSION() AS version');
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      await connection.query('SELECT 1');
      times.push(performance.now() - start);
    }
    const median = times.sort((a, b) => a - b)[10]!;
    ok(`Baza: ${info!.version}`);
    (median > SLOW_DB_MS ? warn : ok)(`Baza odpowiada w ${median.toFixed(1)} ms${median > SLOW_DB_MS ? '. To dużo: powinna stać na tym samym serwerze co strona' : ''}`);

    const files = (await readdir(new URL('../../migrations/', import.meta.url))).filter((name) => name.endsWith('.sql'));
    const [tables] = await connection.query<RowDataPacket[]>("SHOW TABLES LIKE 'schema_migrations'");
    const [done] = tables.length > 0 ? await connection.query<RowDataPacket[]>('SELECT name FROM schema_migrations') : [[]];
    const applied = new Set(done.map((row) => row.name as string));
    const missing = files.filter((name) => !applied.has(name));
    if (missing.length > 0) bad(`Baza: brakuje migracji (${missing.length}). Uruchom: npm run migrate`);
    else ok(`Baza: wszystkie migracje wykonane (${files.length})`);
  } catch (error) {
    bad(`Baza: zapytanie nie powiodło się (${reason(error)})`);
  } finally {
    await connection.end();
  }
}

async function checkSteam(key: string | null) {
  try {
    const response = await get('https://steamcommunity.com/openid/login');
    if (response.status < 500) ok('Steam: logowanie osiągalne');
    else bad(`Steam: HTTP ${response.status}`);
  } catch (error) {
    bad(`Steam: brak połączenia (${reason(error)}), więc nikt się nie zaloguje`);
  }
  if (!key) return warn('Brak STEAM_API_KEY: zamiast nicków będzie „Gracz 12345”');
  try {
    const { status } = await get(`https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?${new URLSearchParams({ key, steamids: ANY_STEAM_ID })}`);
    if (status === 200) ok('Steam: klucz API działa');
    else bad(`Steam: klucz API odrzucony (HTTP ${status})`);
  } catch (error) {
    bad(`Steam: API nie odpowiada (${reason(error)})`);
  }
}

async function checkDiscord() {
  try {
    const { status } = await get('https://discord.com/api/v10/gateway');
    if (status === 200) ok('Discord: osiągalny');
    else warn(`Discord: HTTP ${status}`);
  } catch (error) {
    warn(`Discord: brak połączenia (${reason(error)}), więc wiadomości na kanał nie dojdą`);
  }
}

async function checkSite(origin: string) {
  try {
    const response = await get(`${origin}/api/session`);
    const body = await response.json().catch(() => null) as { devLogin?: boolean } | null;
    if (response.status !== 200 || body?.devLogin !== false) {
      return warn(`Strona pod ${origin} jeszcze nie działa (HTTP ${response.status}). Po uruchomieniu sprawdź ponownie`);
    }
    ok(`Strona działa pod ${origin}`);
    // Zły katalog dokumentów wystawiłby hasło do bazy całemu światu.
    for (const path of ['/.env', '/package.json', '/src/server/main.ts']) {
      const text = await (await get(origin + path)).text();
      if (/DATABASE_URL|"dependencies"|createApp/.test(text)) {
        bad(`${path} JEST PUBLICZNY. Ustaw katalog dokumentów na dist/web${path === '/.env' ? ' i zmień hasło do bazy oraz klucz Steam' : ''}`);
      }
    }
  } catch (error) {
    warn(`Strona pod ${origin} nie odpowiada (${reason(error)}). Przed pierwszym uruchomieniem to normalne`);
  }
}

async function checkPort(target: string) {
  const [host = '', port = '27015'] = target.split(':');
  const socket = connect({ host, port: Number(port) });
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(TIMEOUT_MS) });
    ok(`Połączenie z ${host}:${port} przechodzi`);
  } catch (error) {
    bad(`Brak połączenia z ${host}:${port} (${reason(error)}). Serwer jest wyłączony albo hosting blokuje ten port`);
  } finally {
    socket.on('error', () => {});
    socket.destroy();
  }
}

console.log('Sprawdzam serwer:');
if (Number(process.versions.node.split('.')[0]) >= 24) ok(`Node ${process.versions.node}`);
else bad(`Node ${process.versions.node}, a potrzebny jest co najmniej 24`);
if (existsSync(new URL('../../dist/web/index.html', import.meta.url))) ok('Zbudowana strona jest na miejscu');
else bad('Brak dist/web. Wgraj całą paczkę z npm run release');
const config = readConfig();
if (config) {
  if (config.devLogin) bad('DEV_LOGIN jest włączone: każdy zaloguje się jako każdy');
  if (config.origin.startsWith('https:')) ok(`Adres strony: ${config.origin}`);
  else bad(`APP_URL musi zaczynać się od https:// (jest ${config.origin})`);
  await checkDatabase(config.databaseUrl);
  await checkSteam(config.steamApiKey);
  await checkDiscord();
  await checkSite(config.origin);
}
if (process.argv[2]) await checkPort(process.argv[2]);
console.log(failed ? '\nPopraw błędy powyżej.' : '\nWszystko, co niezbędne, działa.');
process.exitCode = failed ? 1 : 0;
