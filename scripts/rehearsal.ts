/**
 * Próba generalna: 16 fikcyjnych drużyn przechodzi Swiss i playoffy na zbudowanej stronie,
 * wyłącznie przez HTTP, tak jak prawdziwi gracze. Używa osobnej bazy tournament_rehearsal.
 *
 *   npm run build && npm run rehearsal            sama próba
 *   npm run build && npm run rehearsal -- --keep  zostawia stronę włączoną do obejrzenia
 */
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import mysql from 'mysql2/promise';
import { migrate } from '../src/server/db.ts';
import type { Session, Team } from '../src/shared/api.ts';
import { ACTIVE_DUTY, MAPS } from '../src/shared/cs2.ts';
import type { HistoryEntry, MatchView } from '../src/shared/play.ts';
import type { Tournament, TournamentSettings } from '../src/shared/tournament.ts';

const DATABASE = 'tournament_rehearsal';
const PORT = 3100;
const ORIGIN = `http://localhost:${PORT}`;
// Node 24.15 na Windows potrafi się wyłączyć bez komunikatu (0xC0000409) przy wielu
// naraz połączeniach fetch do `localhost`; przez adres IPv4 tego nie zaobserwowano.
const ADDRESS = `http://127.0.0.1:${PORT}`;
const VIEWERS = 100;
const HOUR = 3_600_000;

if (!process.env.DATABASE_URL) throw new Error('Ustaw DATABASE_URL');
if (!existsSync(new URL('../dist/web/index.html', import.meta.url))) throw new Error('Najpierw uruchom npm run build');
const databaseUrl = new URL(process.env.DATABASE_URL);
if (!['127.0.0.1', 'localhost'].includes(databaseUrl.hostname)) throw new Error('Próba działa tylko na lokalnej bazie');
databaseUrl.pathname = `/${DATABASE}`;
const env = { ...process.env, DATABASE_URL: databaseUrl.href, APP_URL: ORIGIN, PORT: String(PORT), DEV_LOGIN: '1', NODE_ENV: '' };

const passed = (message: string) => console.log(`  ok  ${message}`);
const step = (message: string) => console.log(`\n${message}`);

let server: ChildProcess | undefined;
async function startServer() {
  const child = spawn(process.execPath, ['src/server/main.ts'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  server = child;
  await new Promise<void>((resolve, reject) => {
    child.stdout!.once('data', () => resolve());
    child.once('exit', (code) => reject(new Error(`Serwer nie wystartował (kod ${code})`)));
  });
}
async function stopServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const gone = new Promise((resolve) => server!.once('exit', resolve));
  server.kill();
  await gone;
}

type ErrorBody = { error?: { code: string; message: string } };
async function request<T>(cookie: string, method: string, path: string, body?: object) {
  const response = await fetch(`${ADDRESS}/api${path}`, {
    method,
    headers: { origin: ORIGIN, cookie, ...(body && { 'content-type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T & ErrorBody, response };
}
async function ok<T>(cookie: string, method: string, path: string, body?: object): Promise<T> {
  const result = await request<T>(cookie, method, path, body);
  assert.ok(result.status < 300, `${method} ${path}: ${result.status} ${result.body?.error?.message}`);
  return result.body;
}
async function refused(code: string, cookie: string, method: string, path: string, body?: object) {
  const result = await request(cookie, method, path, body);
  assert.equal(result.body?.error?.code, code, `${method} ${path}`);
}
async function logIn(nick: string): Promise<string> {
  const { status, response } = await request('', 'POST', '/auth/dev', { nick });
  assert.equal(status, 204);
  return response.headers.getSetCookie()[0]!.split(';')[0]!;
}

/** Powtarzalna losowość, żeby nieudaną próbę dało się odtworzyć. */
let seed = 2026;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)]!;

/** Losowy, ale możliwy wynik; w BO3 przegrany czasem urywa mapę. */
function score(match: MatchView, winner: 'A' | 'B', maps?: string[]) {
  const map = (side: 'A' | 'B', name: string) => {
    const [high, low] = random() < 0.15 ? [16, 14] : [13, Math.floor(random() * 12)];
    return side === 'A' ? { map: name, a: high, b: low } : { map: name, a: low, b: high };
  };
  const start = Math.floor(random() * MAPS.length);
  const name = (index: number) => maps?.[index] ?? MAPS[(start + index) % MAPS.length]!;
  const loser = winner === 'A' ? 'B' : 'A';
  // Przegrany urywa najwyżej tyle map, żeby ostatnią i tak wygrał zwycięzca.
  const needed = (match.bestOf + 1) / 2;
  const lost = Math.floor(random() * needed);
  const sides = [winner, ...Array.from({ length: lost }, () => loser), ...Array.from({ length: needed - 1 }, () => winner)] as const;
  return { maps: sides.map((side, index) => map(side, name(index))) };
}

async function rehearse() {
  step('1. Drużyny i zapisy');
  const organizer = await logIn('Organizator');
  await refused('NOT_ORGANIZER', organizer, 'POST', '/tournaments', {});
  const admin = await mysql.createConnection(databaseUrl.href);
  const [[account]] = await admin.query<mysql.RowDataPacket[]>("SELECT steam_id FROM users WHERE nick = 'Organizator'");
  await admin.end();
  await promisify(execFile)(process.execPath, ['src/server/grant.ts', 'organizer', account!.steam_id], { env });
  passed('uprawnienia organizatora nadane poleceniem');

  const settings: TournamentSettings = {
    name: 'Próba generalna',
    rules: 'Turniej próbny na fikcyjnych drużynach.',
    maxTeams: 16,
    inviteOnly: false,
    captainDates: true,
    registrationEndsAt: new Date(Date.now() + HOUR).toISOString(),
    startsAt: new Date(Date.now() + 2 * HOUR).toISOString(),
    stages: [
      { format: 'swiss', bestOf: 1, decidingBestOf: 3 },
      { format: 'single_elimination', bestOf: 3, finalBestOf: 5, thirdPlace: true },
    ],
    mapPool: ACTIVE_DUTY,
  };
  const { slug } = await ok<Tournament>(organizer, 'POST', '/tournaments', settings);
  const path = `/tournaments/${slug}`;
  await ok(organizer, 'POST', `${path}/publish`);

  /** Zakłada drużynę i zbiera skład z linku, wszyscy dołączają naraz. */
  const createTeam = async (number: number, size: number) => {
    const captain = await logIn(`Kapitan ${number}`);
    const team = await ok<Team>(captain, 'POST', '/teams', { name: `Drużyna ${number}`, tag: `D${number}` });
    const members = await Promise.all(Array.from({ length: size - 1 }, (_, i) => logIn(`Gracz ${number}-${i + 1}`)));
    await Promise.all(members.map((cookie) => ok(cookie, 'POST', `/invites/${team.inviteToken}/join`)));
    return { id: team.id, captain, members };
  };
  const teams = await Promise.all(Array.from({ length: 17 }, (_, i) => createTeam(i + 1, i % 3 === 0 ? 7 : 5)));
  const incomplete = await createTeam(18, 4);
  await refused('TEAM_INCOMPLETE', incomplete.captain, 'POST', `${path}/registrations`, { teamId: incomplete.id });
  await Promise.all(teams.map(({ id, captain }) => ok(captain, 'POST', `${path}/registrations`, { teamId: id })));
  passed('17 drużyn zgłosiło się równocześnie, niepełny skład odrzucony');

  const captains = new Map<number, string>();
  for (const { id, captain } of teams) {
    const { registrations } = await ok<Tournament>(captain, 'GET', path);
    captains.set(registrations.find((entry) => entry.team.id === id)!.id, captain);
  }
  const ids = [...captains.keys()];
  for (const id of ids.slice(0, 16)) await ok(organizer, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
  await refused('TOURNAMENT_FULL', organizer, 'PUT', `${path}/registrations/${ids[16]}/status`, { status: 'accepted' });
  let state = await ok<Tournament>(organizer, 'POST', `${path}/start`);
  assert.equal(state.registrations.filter((entry) => entry.status === 'accepted').length, 16);
  passed('16 miejsc zajętych, siedemnasta drużyna odrzucona przy starcie');

  const judge = await logIn('Sędzia');
  const idOf = async (cookie: string) => (await ok<Session>(cookie, 'GET', '/session')).user!.id;
  await ok(organizer, 'PUT', `${path}/judges/${await idOf(judge)}`);
  const [firstTeam] = state.registrations;
  const leaving = firstTeam!.players.find((player) => !player.nick.startsWith('Kapitan'))!;
  const replacement = await idOf(await logIn('Zmiennik'));
  state = await ok<Tournament>(organizer, 'PUT', `${path}/registrations/${firstTeam!.id}/players/${leaving.id}`, { replacementId: replacement });
  assert.ok(state.registrations[0]!.players.some((player) => player.id === replacement));
  passed('sędzia dodany, a gracz podmieniony po starcie');

  // Własny rachunek zwycięstw, niezależny od silnika.
  const winners = new Map<string, number>();
  const at = (stage: number, key: string) => `${path}/stages/${stage}/matches/${key}`;
  const matchesOf = (stage: number) => state.play.find((entry) => entry.position === stage)!.matches;
  const refresh = async () => { state = await ok<Tournament>(organizer, 'GET', path); };
  const team = (match: MatchView, side: 'A' | 'B') => (side === 'A' ? match.teamA : match.teamB)!;
  const captainOf = (match: MatchView, side: 'A' | 'B') => captains.get(team(match, side))!;

  /** Kapitanowie na zmianę banują i wybierają losowe mapy. */
  async function doVeto(stage: number, match: MatchView): Promise<string[]> {
    let veto = match.veto!;
    while (veto.next) {
      const { next, available, steps } = veto;
      const updated: Tournament = await ok<Tournament>(captainOf(match, next.team), 'POST', `${at(stage, match.key)}/veto`,
        { step: steps.length, move: next.type === 'side' ? pick(['CT', 'T']) : pick(available) });
      veto = updated.play.find((entry) => entry.position === stage)!.matches.find((entry) => entry.key === match.key)!.veto!;
      vetoMoves++;
    }
    return veto.maps.map((entry) => entry.map);
  }
  async function refreshMatch(stage: number, match: MatchView) {
    const { play } = await ok<Tournament>('', 'GET', path);
    const fresh = play.find((entry) => entry.position === stage)!.matches.find((entry) => entry.key === match.key)!;
    assert.equal(fresh.status, 'live');
    match.veto = fresh.veto;
  }
  let vetoMoves = 0;
  async function report(stage: number, match: MatchView, winner: 'A' | 'B', by: 'A' | 'B') {
    await ok(captainOf(match, by), 'POST', `${at(stage, match.key)}/reports`, score(match, winner, await doVeto(stage, match)));
    const rival = captainOf(match, by === 'A' ? 'B' : 'A');
    const seen = await ok<Tournament>(rival, 'GET', path);
    const { report: found } = seen.play.find((entry) => entry.position === stage)!.matches.find((entry) => entry.key === match.key)!;
    return { rival, reportId: found!.id };
  }
  async function playMatch(stage: number, match: MatchView) {
    await doVeto(stage, match);
    await Promise.all((['A', 'B'] as const).map((side) =>
      ok(captainOf(match, side), 'PUT', `${at(stage, match.key)}/ready`, { ready: true })));
    // Od teraz stan meczu z serwera zawiera gotowe veto.
    await refreshMatch(stage, match);
    const winner = pick(['A', 'B'] as const);
    const { rival, reportId } = await report(stage, match, winner, pick(['A', 'B'] as const));
    await ok(rival, 'POST', `${at(stage, match.key)}/confirm`, { reportId });
    winners.set(`${stage}/${match.key}`, team(match, winner));
  }
  /** Kapitanowie wszystkich otwartych meczów działają równocześnie. */
  async function playOpen(stage: number) {
    await refresh();
    await Promise.all(matchesOf(stage).filter((match) => match.status === 'ready').map((match) => playMatch(stage, match)));
    await refresh();
    for (const match of matchesOf(stage)) if (match.automatic) winners.set(`${stage}/${match.key}`, match.winner!);
  }
  async function publishRound() {
    await refresh();
    const { round, pairs, rematches } = state.proposal!;
    assert.deepEqual(rematches, [], `powtórki w rundzie ${round}`);
    state = await ok<Tournament>(organizer, 'POST', `${path}/rounds`, { pairs, scheduledAt: new Date(Date.now() + HOUR).toISOString() });
    return matchesOf(1).filter((match) => match.round === round);
  }
  async function dispute(stage: number, match: MatchView) {
    const { rival, reportId } = await report(stage, match, 'A', 'A');
    await ok(rival, 'POST', `${at(stage, match.key)}/dispute`, { reportId, note: 'To my wygraliśmy' });
    // W Swiss rozstrzyga organizator, w playoffach sędzia.
    await ok(stage === 1 ? organizer : judge, 'PUT', `${at(stage, match.key)}/result`, score(match, 'B'));
    winners.set(`${stage}/${match.key}`, team(match, 'B'));
  }
  function checkStandings() {
    for (const row of state.play[0]!.standings) {
      const played = matchesOf(1).filter((match) => match.winner !== null && (match.teamA === row.team || match.teamB === row.team));
      const won = played.filter((match) => winners.get(`1/${match.key}`) === row.team).length;
      assert.deepEqual([row.wins, row.losses], [won, played.length - won], `bilans drużyny ${row.team}`);
    }
  }

  step('2. Swiss');
  let round = await publishRound();
  await dispute(1, round[0]!);
  await playOpen(1);
  passed('runda 1: spór rozstrzygnięty przez organizatora');

  round = await publishRound();
  await ok(organizer, 'PUT', `${at(1, round[0]!.key)}/result`, { walkover: 'B' });
  winners.set(`1/${round[0]!.key}`, team(round[0]!, 'B'));
  await playOpen(1);
  passed('runda 2: walkower');

  await publishRound();
  const wrong = matchesOf(1).find((match) => match.round === 2 && match.key !== round[0]!.key)!;
  const right = wrong.winner === wrong.teamA ? 'B' : 'A';
  await ok(organizer, 'PUT', `${at(1, wrong.key)}/result`, score(wrong, right));
  winners.set(`1/${wrong.key}`, team(wrong, right));
  round = await publishRound();
  assert.equal(round[0]!.round, 3);
  passed('korekta wyniku z rundy 2 cofnęła opublikowaną rundę 3 i pary ułożono od nowa');
  const quitter = round.at(-1)!.teamA!;
  await ok(organizer, 'PUT', `${path}/registrations/${quitter}/withdrawal`, { withdrawn: true });
  await playOpen(1);
  checkStandings();
  passed('runda 3: jedna drużyna się wycofała i przegrywa walkowerem');

  const beforeRestart = await ok<Tournament>('', 'GET', path);
  await stopServer();
  await startServer();
  assert.deepEqual(await ok<Tournament>('', 'GET', path), beforeRestart);
  assert.ok((await ok<Session>(organizer, 'GET', '/session')).user);
  passed('restart serwera w trakcie: stan i zalogowanie zachowane');

  while ((await refresh(), state.proposal)) {
    await publishRound();
    await playOpen(1);
  }
  checkStandings();
  const standings = state.play[0]!.standings;
  assert.equal(standings.filter((row) => row.status === 'advanced').length, 8);
  assert.equal(standings.filter((row) => row.status === 'eliminated').length, 8);
  assert.equal(standings.find((row) => row.team === quitter)!.losses, 3);
  const pairs = matchesOf(1).map((match) => [match.teamA, match.teamB].sort().join('-'));
  assert.equal(new Set(pairs).size, pairs.length);
  passed(`${pairs.length} meczów w 5 rundach bez powtórek, 8 drużyn awansowało, tabela zgadza się z własnym rachunkiem`);

  step('3. Playoffy');
  await ok(organizer, 'POST', `${path}/next-stage`, { registrationIds: state.nextSeeds });
  await playOpen(2);
  const semifinal = matchesOf(2).find((match) => match.round === 2)!;
  await dispute(2, semifinal);
  await playOpen(2);
  await refused('DEPENDENT_STARTED', organizer, 'PUT', `${at(2, 'r1m1')}/result`,
    score(matchesOf(2)[0]!, matchesOf(2)[0]!.winner === matchesOf(2)[0]!.teamA ? 'B' : 'A'));
  while (state.status !== 'finished') await playOpen(2);
  const final = matchesOf(2).find((match) => match.round === 3 && match.key !== 'third')!;
  assert.equal(final.winner, winners.get(`2/${final.key}`));
  for (const match of matchesOf(2)) assert.equal(match.winner, winners.get(`2/${match.key}`), match.key);
  const champion = state.registrations.find((entry) => entry.id === final.winner)!.team.name;
  passed(`turniej zakończony, wygrywa ${champion}; mapy ustaliło veto (${vetoMoves} ruchów)`);

  step('4. Co widzi kibic');
  const visitor = await ok<Tournament>('', 'GET', path);
  assert.ok(visitor.play.every((stage) => stage.matches.every((match) => match.report === null && match.mySide === null)));
  assert.ok(!visitor.canManage && visitor.registrations.every((entry) => entry.status === 'accepted'));
  await refused('NOT_JUDGE', '', 'GET', `${path}/history`);
  const history = await ok<HistoryEntry[]>(organizer, 'GET', `${path}/history`);
  assert.equal(history.filter((entry) => entry.action === 'dispute').length, 2);
  for (const tab of ['', '/drabinka', '/tabela', '/mecze', '/druzyny', '/regulamin']) {
    const html = await (await fetch(`${ADDRESS}/turnieje/${slug}${tab}`)).text();
    assert.match(html, /og:title" content="Próba generalna"/);
  }
  passed('strona i podgląd linku działają, zgłoszenia i historia są ukryte');

  const times = (await Promise.all(Array.from({ length: VIEWERS }, async () => {
    const own: number[] = [];
    for (let i = 0; i < 5; i++) {
      const started = performance.now();
      await ok('', 'GET', path);
      own.push(performance.now() - started);
    }
    return own;
  }))).flat().sort((a, b) => a - b);
  passed(`${VIEWERS} kibiców naraz: mediana ${Math.round(times[times.length / 2]!)} ms, 95% poniżej ${Math.round(times[Math.floor(times.length * 0.95)]!)} ms`);
  return slug;
}

const serverUrl = new URL(databaseUrl);
serverUrl.pathname = '/';
const admin = await mysql.createConnection(serverUrl.href);
await admin.query(`DROP DATABASE IF EXISTS ${DATABASE}`);
await admin.query(`CREATE DATABASE ${DATABASE}`);
await admin.end();
await migrate(databaseUrl.href);
try {
  await startServer();
  const slug = await rehearse();
  console.log('\nPróba generalna zaliczona.');
  if (process.argv.includes('--keep')) {
    console.log(`Strona: ${ORIGIN}/turnieje/${slug} (Ctrl+C kończy; konto testowe: Organizator)`);
    await new Promise((resolve) => server!.once('exit', resolve));
  }
} finally {
  await stopServer();
}
