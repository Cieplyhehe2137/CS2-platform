import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, test } from 'node:test';
import mysql from 'mysql2/promise';
import { createApp } from '../src/server/app.ts';
import { loadConfig } from '../src/server/config.ts';
import type { Config } from '../src/server/config.ts';
import { createDb, migrate, rows, run } from '../src/server/db.ts';
import type { Db } from '../src/server/db.ts';
import type { Invite, Session, Team } from '../src/shared/api.ts';
import type { Tournament, TournamentSettings, TournamentSummary } from '../src/shared/tournament.ts';

const url = process.env.TEST_DATABASE_URL;
const ORIGIN = 'http://localhost:5173';
const STEAM_ID = '76561198000000001';
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

test('logowanie testowe nie uruchomi się poza localhostem', () => {
  const env = { APP_URL: 'https://example.com', DATABASE_URL: 'mysql://x', DEV_LOGIN: '1' };
  assert.throws(() => loadConfig(env), /DEV_LOGIN/);
  assert.throws(() => loadConfig({ ...env, APP_URL: ORIGIN, NODE_ENV: 'production' }), /DEV_LOGIN/);
  assert.equal(loadConfig({ ...env, DEV_LOGIN: '' }).devLogin, false);
});

describe('API na prawdziwej bazie', { skip: url ? false : 'brak TEST_DATABASE_URL' }, () => {
  let db: Db;
  const servers: { close: () => unknown }[] = [];
  let base = '';
  let steamSays = 'is_valid:true';
  let steamCalls: string[] = [];

  const fakeSteam = (async (input: string, init?: RequestInit) => {
    steamCalls.push(`${input} ${init?.body ?? ''}`);
    return input.includes('GetPlayerSummaries')
      ? Response.json({ response: { players: [{ personaname: 'Żółw', avatarfull: 'https://a/b.jpg' }] } })
      : new Response(`ns:http://specs.openid.net/auth/2.0\n${steamSays}\n`);
  }) as typeof fetch;

  async function listen(overrides: Partial<Config> = {}): Promise<string> {
    const config: Config = {
      origin: ORIGIN, port: 0, databaseUrl: url!, steamApiKey: 'key', devLogin: true, ...overrides,
    };
    return new Promise((resolve) => {
      const server = createApp(db, config, fakeSteam).listen(0, '127.0.0.1', () => {
        resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
      });
      servers.push(server);
    });
  }

  before(async () => {
    const target = new URL(url!);
    const name = target.pathname.slice(1);
    assert.match(name, /^\w+_test$/, 'baza testowa musi kończyć się na _test');
    target.pathname = '/';
    const admin = await mysql.createConnection(target.href);
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.query(`CREATE DATABASE ${name}`);
    await admin.end();
    assert.equal((await migrate(url!)).length, 2);
    assert.deepEqual(await migrate(url!), []);
    db = createDb(url!);
    base = await listen();
  });
  after(async () => {
    servers.forEach((server) => server.close());
    await db?.end();
  });
  beforeEach(async () => {
    steamSays = 'is_valid:true';
    steamCalls = [];
    for (const table of ['tournaments', 'teams', 'sessions', 'users']) await run(db, `DELETE FROM ${table}`);
  });

  const cookiesOf = (response: Response) =>
    response.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ');

  async function call<T = { error: { code: string } }>(
    cookie: string, method: string, path: string, body?: object, headers: Record<string, string> = {},
  ): Promise<{ status: number; body: T }> {
    const response = await fetch(`${base}/api${path}`, {
      method,
      headers: { origin: ORIGIN, cookie, 'content-type': 'application/json', ...headers },
      ...(body && { body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
  }
  async function user(nick: string) {
    const response = await fetch(`${base}/api/auth/dev`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ nick }),
    });
    assert.equal(response.status, 204);
    const cookie = cookiesOf(response);
    const session = await call<Session>(cookie, 'GET', '/session');
    return { cookie, id: session.body.user!.id };
  }
  async function teamWith(count: number) {
    const captain = await user('kapitan');
    const created = await call<Team>(captain.cookie, 'POST', '/teams', { name: 'Wilki', tag: 'WLK' });
    assert.equal(created.status, 201);
    const others = [];
    for (let i = 1; i < count; i++) {
      const joined = await user(`gracz${i}`);
      const result = await call(joined.cookie, 'POST', `/invites/${created.body.inviteToken}/join`);
      assert.equal(result.status, 200);
      others.push(joined);
    }
    return { captain, others, team: created.body, path: `/teams/${created.body.id}` };
  }
  const code = async (result: Promise<{ status: number; body: { error: { code: string } } }>) => {
    const { status, body } = await result;
    return `${status} ${body.error.code}`;
  };

  async function startSteam(next = '/', server = base) {
    const response = await fetch(`${server}/api/auth/steam?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
    const target = new URL(response.headers.get('location')!);
    assert.equal(target.origin + target.pathname, 'https://steamcommunity.com/openid/login');
    const returnTo = target.searchParams.get('openid.return_to')!;
    const claimed = `https://steamcommunity.com/openid/id/${STEAM_ID}`;
    const params = new URLSearchParams({
      state: new URL(returnTo).searchParams.get('state')!,
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'id_res',
      'openid.op_endpoint': 'https://steamcommunity.com/openid/login',
      'openid.claimed_id': claimed,
      'openid.identity': claimed,
      'openid.return_to': returnTo,
      'openid.response_nonce': '2026-12-26T00:00:00Zabc',
      'openid.signed': 'signed,op_endpoint,claimed_id,identity,return_to,response_nonce,assoc_handle',
      'openid.sig': 'x',
    });
    const finish = (cookie = cookiesOf(response)) =>
      fetch(`${server}/api/auth/steam/callback?${params}`, { headers: { cookie }, redirect: 'manual' });
    return { params, finish };
  }

  test('logowanie przez Steam zakłada konto i wraca na właściwą stronę', async () => {
    const { finish } = await startSteam('/dolacz/abc');
    const response = await finish();
    assert.equal(response.headers.get('location'), '/dolacz/abc');
    assert.match(response.headers.getSetCookie().join(), /session=[^;]+;.*HttpOnly; SameSite=Lax/);
    assert.match(steamCalls[0]!, /openid.mode=check_authentication/);
    const { body } = await call<Session>(cookiesOf(response), 'GET', '/session');
    assert.equal(body.user!.nick, 'Żółw');
    assert.equal(body.user!.isOrganizer, false);

    await (await startSteam()).finish();
    assert.equal((await rows(db, 'SELECT id FROM users')).length, 1);
  });

  test('bez klucza Steam nie nadpisuje znanego nicku', async () => {
    await (await startSteam()).finish();
    const keyless = await listen({ steamApiKey: null });
    await (await startSteam('/', keyless)).finish();
    assert.deepEqual(await rows(db, 'SELECT nick, avatar FROM users'), [{ nick: 'Żółw', avatar: 'https://a/b.jpg' }]);
    await run(db, 'DELETE FROM users');
    await (await startSteam('/', keyless)).finish();
    assert.deepEqual(await rows(db, 'SELECT nick FROM users'), [{ nick: 'Gracz 00001' }]);
  });

  test('odrzuca podrobione odpowiedzi Steama', async () => {
    const failed = async (response: Response) => {
      assert.equal(response.headers.get('location'), '/?logowanie=blad');
      assert.deepEqual(await rows(db, 'SELECT id FROM users'), []);
    };
    await failed(await (await startSteam()).finish('')); // inna przeglądarka
    const cases: [string, string][] = [
      ['openid.claimed_id', `https://steamcommunity.com.evil.pl/openid/id/${STEAM_ID}`],
      ['openid.identity', 'https://steamcommunity.com/openid/id/76561198000000002'],
      ['openid.return_to', 'https://evil.pl/api/auth/steam/callback'],
      ['openid.op_endpoint', 'https://evil.pl/openid'],
      ['openid.signed', 'op_endpoint,return_to,response_nonce'],
      ['openid.mode', 'cancel'],
    ];
    for (const [name, value] of cases) {
      const attempt = await startSteam();
      attempt.params.set(name, value);
      await failed(await attempt.finish());
    }
    const doubled = await startSteam();
    doubled.params.append('openid.claimed_id', 'https://steamcommunity.com/openid/id/76561198000000002');
    await failed(await doubled.finish());
    assert.deepEqual(steamCalls, []);
    steamSays = 'is_valid:false';
    await failed(await (await startSteam()).finish());
  });

  test('po logowaniu nie przekierowuje na obcą stronę', async () => {
    for (const next of ['https://evil.pl', '//evil.pl', '/\\evil.pl', '/\t/evil.pl']) {
      const response = await (await startSteam(next)).finish();
      assert.equal(response.headers.get('location'), '/', next);
    }
  });

  test('sesja wygasa i ginie po wylogowaniu', async () => {
    const { cookie } = await user('a');
    assert.equal((await call(cookie, 'POST', '/auth/logout')).status, 204);
    assert.equal((await call<Session>(cookie, 'GET', '/session')).body.user, null);
    const second = await user('a');
    await run(db, 'UPDATE sessions SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 SECOND');
    assert.equal((await call<Session>(second.cookie, 'GET', '/session')).body.user, null);
  });

  test('zmiany wymagają logowania i naszej strony', async () => {
    const team = { name: 'Wilki', tag: 'WLK' };
    assert.equal(await code(call('', 'POST', '/teams', team)), '401 NOT_LOGGED_IN');
    const { cookie } = await user('a');
    assert.equal(await code(call(cookie, 'POST', '/teams', team, { origin: 'https://evil.pl' })), '403 BAD_ORIGIN');
    const production = await listen({ devLogin: false });
    const response = await fetch(`${production}/api/auth/dev`, { method: 'POST', headers: { origin: ORIGIN } });
    assert.equal(response.status, 404);
  });

  test('sprawdza nazwę i tag drużyny', async () => {
    const { captain, path } = await teamWith(1);
    const create = (name: unknown, tag: unknown) => code(call(captain.cookie, 'POST', '/teams', { name, tag }));
    assert.equal(await create('WILKI', 'ABC'), '409 NAME_TAKEN');
    assert.equal(await create('x', 'ABC'), '400 INVALID_INPUT');
    assert.equal(await create('x'.repeat(33), 'ABC'), '400 INVALID_INPUT');
    assert.equal(await create('Nowa', 'A B'), '400 INVALID_INPUT');
    assert.equal(await create('Nowa', undefined), '400 INVALID_INPUT');
    assert.equal(await create('Niewidzialna\u200b', 'ABC'), '400 INVALID_INPUT');
    const renamed = await call<Team>(captain.cookie, 'PATCH', path, { name: ' Żbiki   Łódź ', tag: 'ŻBK' });
    assert.deepEqual([renamed.body.name, renamed.body.tag], ['Żbiki Łódź', 'ŻBK']);
  });

  test('zaproszenia: pięciu do składu, dwóch na rezerwę, ósmy odpada', async () => {
    const { captain, others, team, path } = await teamWith(7);
    const shown = await call<Team>('', 'GET', path);
    assert.deepEqual(shown.body.members.map((m) => m.role),
      [...Array(5).fill('player'), ...Array(2).fill('substitute')]);
    assert.equal(shown.body.inviteToken, null);
    assert.equal((await call<Team>(others[0]!.cookie, 'GET', path)).body.inviteToken, null);

    const join = `/invites/${team.inviteToken}/join`;
    const late = await user('ósmy');
    assert.equal(await code(call(late.cookie, 'POST', join)), '409 TEAM_FULL');
    assert.equal((await call<Invite>(late.cookie, 'GET', `/invites/${team.inviteToken}`)).body.full, true);
    assert.equal((await call(others[0]!.cookie, 'POST', join)).status, 200); // już w drużynie
    await call(captain.cookie, 'POST', `${path}/invite`);
    assert.equal(await code(call(late.cookie, 'POST', join)), '404 INVITE_NOT_FOUND');
    assert.equal(await code(call(late.cookie, 'GET', '/invites/%C5%BC%F0%9F%98%80')), '404 INVITE_NOT_FOUND');
  });

  test('równoczesne dołączanie nie przekracza limitu', async () => {
    const { team, path } = await teamWith(6);
    const rivals = [];
    for (let i = 0; i < 6; i++) rivals.push(await user(`rywal${i}`));
    const results = await Promise.all(
      rivals.map((rival) => call(rival.cookie, 'POST', `/invites/${team.inviteToken}/join`)));
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409, 409, 409, 409]);
    assert.equal((await call<Team>('', 'GET', path)).body.members.length, 7);
  });

  test('tylko kapitan zarządza drużyną', async () => {
    const { others: [player, other], path } = await teamWith(3);
    const denied = [
      call(player!.cookie, 'PATCH', path, { name: 'Moja', tag: 'MOJ' }),
      call(player!.cookie, 'DELETE', path),
      call(player!.cookie, 'POST', `${path}/invite`),
      call(player!.cookie, 'PUT', `${path}/captain`, { userId: player!.id }),
      call(player!.cookie, 'PATCH', `${path}/members/${other!.id}`, { role: 'substitute' }),
      call(player!.cookie, 'DELETE', `${path}/members/${other!.id}`),
      call(player!.cookie, 'PUT', `${path}/logo`, PNG, { 'content-type': 'image/png' }),
    ];
    for (const result of denied) assert.equal(await code(result), '403 NOT_CAPTAIN');
    assert.equal((await call(player!.cookie, 'DELETE', `${path}/members/${player!.id}`)).status, 200);
  });

  test('kapitan zmienia role, przekazuje opaskę i dopiero wtedy odchodzi', async () => {
    const { captain, others, path } = await teamWith(6);
    const substitute = others[4]!;
    const role = (id: number, value: string) =>
      call(captain.cookie, 'PATCH', `${path}/members/${id}`, { role: value });
    assert.equal(await code(role(substitute.id, 'player')), '409 ROLE_FULL');
    assert.equal((await role(captain.id, 'substitute')).status, 200);
    assert.equal((await role(substitute.id, 'player')).status, 200);

    const leave = () => call(captain.cookie, 'DELETE', `${path}/members/${captain.id}`);
    assert.equal(await code(leave()), '409 CAPTAIN_CANNOT_LEAVE');
    const stranger = await user('obcy');
    const handOver = (userId: unknown) => call(captain.cookie, 'PUT', `${path}/captain`, { userId });
    assert.equal(await code(handOver(stranger.id)), '404 NOT_A_MEMBER');
    assert.equal(await code(handOver('x')), '404 NOT_A_MEMBER');
    assert.equal((await handOver(substitute.id)).status, 200);
    assert.equal((await leave()).status, 200);
    assert.equal((await call(substitute.cookie, 'DELETE', path)).status, 204);
    assert.equal(await code(call('', 'GET', path)), '404 NOT_FOUND');
  });

  test('logo: sprawdza zawartość i rozmiar, zmienia adres po podmianie', async () => {
    const { captain, path } = await teamWith(1);
    const upload = (data: Buffer, type = 'image/png') =>
      call<Team & { error: { code: string } }>(captain.cookie, 'PUT', `${path}/logo`, data, { 'content-type': type });
    assert.equal(await code(upload(Buffer.from('<svg onload="x">'))), '400 INVALID_LOGO');
    assert.equal(await code(upload(PNG, 'text/html')), '400 INVALID_LOGO');
    assert.equal(await code(upload(Buffer.concat([PNG, Buffer.alloc(512 * 1024)]))), '413 TOO_LARGE');
    const first = (await upload(PNG)).body.logoUrl!;
    const image = await fetch(base + first);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);
    assert.notEqual((await upload(Buffer.concat([PNG, PNG]))).body.logoUrl, first);
  });

  const inDays = (days: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + days * 86_400_000).toISOString();
  const settings = (changes: Partial<TournamentSettings> = {}): TournamentSettings => ({
    name: 'Zimowy Puchar Łodzi',
    rules: 'Bez cheatów.',
    maxTeams: 8,
    registrationEndsAt: inDays(1),
    startsAt: inDays(2),
    stages: [
      { format: 'swiss', bestOf: 1, decidingBestOf: 3 },
      { format: 'single_elimination', bestOf: 3, finalBestOf: 3, thirdPlace: true },
    ],
    ...changes,
  });
  const bracket = (maxTeams: number) => settings({
    maxTeams,
    stages: [{ format: 'single_elimination', bestOf: 1, finalBestOf: 1, thirdPlace: false }],
  });
  async function organizer(nick = 'organizator') {
    const account = await user(nick);
    await run(db, 'UPDATE users SET is_organizer = 1 WHERE id = ?', [account.id]);
    return account;
  }
  async function published(body = settings()) {
    const owner = await organizer();
    const created = await call<Tournament>(owner.cookie, 'POST', '/tournaments', body);
    assert.equal(created.status, 201);
    const path = `/tournaments/${created.body.slug}`;
    assert.equal((await call(owner.cookie, 'POST', `${path}/publish`)).status, 200);
    return { owner, path };
  }
  /** Drużyna wstawiona prosto do bazy; `size` graczy, z czego pierwszych pięciu w składzie. */
  async function squad(name: string, size = 5) {
    const captain = await user(`${name}-kapitan`);
    const { insertId: id } = await run(db,
      'INSERT INTO teams (name, tag, captain_id, invite_token) VALUES (?, ?, ?, ?)',
      [name, 'TAG', captain.id, name.padEnd(22, '_').slice(0, 22)]);
    const ids = [captain.id];
    for (let i = 1; i < size; i++) ids.push((await user(`${name}-${i}`)).id);
    for (const [index, userId] of ids.entries()) {
      await run(db, 'INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, ?)',
        [id, userId, index < 5 ? 'player' : 'substitute']);
    }
    return { ...captain, teamId: id, ids };
  }
  type Squad = Awaited<ReturnType<typeof squad>>;
  const register = (path: string, team: Squad) =>
    call<Tournament & { error: { code: string } }>(team.cookie, 'POST', `${path}/registrations`, { teamId: team.teamId });
  const idOf = (tournament: Tournament, team: Squad) =>
    tournament.registrations.find((entry) => entry.team.id === team.teamId)!.id;

  test('turniej: szkic widzi tylko organizator, publikacja otwiera zapisy', async () => {
    const owner = await organizer();
    const guest = await user('gość');
    assert.equal(await code(call(guest.cookie, 'POST', '/tournaments', settings())), '403 NOT_ORGANIZER');
    const created = await call<Tournament>(owner.cookie, 'POST', '/tournaments', settings());
    const { registrations, organizer: name, ...draft } = created.body;
    assert.equal(draft.slug, 'zimowy-puchar-lodzi');
    assert.deepEqual([draft.status, draft.registrationOpen, draft.canManage, name], ['draft', false, true, 'organizator']);
    assert.deepEqual(registrations, []);
    const { name: _n, ...expected } = settings();
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(draft[key as keyof typeof draft], value, key);

    const path = `/tournaments/${draft.slug}`;
    assert.equal(await code(call(guest.cookie, 'GET', path)), '404 NOT_FOUND');
    assert.equal(await code(call(guest.cookie, 'POST', `${path}/publish`)), '404 NOT_FOUND');
    assert.deepEqual((await call<TournamentSummary[]>('', 'GET', '/tournaments')).body, []);
    assert.equal((await call<TournamentSummary[]>(owner.cookie, 'GET', '/tournaments')).body.length, 1);
    assert.equal((await call<Tournament>(owner.cookie, 'POST', `${path}/publish`)).body.registrationOpen, true);
    assert.equal((await call<TournamentSummary[]>('', 'GET', '/tournaments')).body.length, 1);
    assert.equal((await call<Tournament>('', 'GET', path)).body.canManage, false);

    const twin = await call<Tournament>(owner.cookie, 'POST', '/tournaments', settings());
    assert.match(twin.body.slug, /^zimowy-puchar-lodzi-[0-9a-f]{6}$/);
  });

  test('turniej: odrzuca niespójne ustawienia', async () => {
    const owner = await organizer();
    const swiss = settings().stages[0]!;
    const bad: [string, object][] = [
      ['Swiss dla 12', settings({ maxTeams: 12 })],
      ['3 drużyny', bracket(3)],
      ['17 drużyn', bracket(17)],
      ['bez faz', settings({ stages: [] })],
      ['dwa razy Swiss', settings({ stages: [swiss, swiss] })],
      ['BO5', settings({ stages: [{ ...swiss, bestOf: 5 as 3 }] })],
      ['zapisy po starcie', settings({ registrationEndsAt: inDays(3) })],
      ['zła data', settings({ startsAt: 'jutro' })],
      ['data bez strefy', settings({ startsAt: '2030-01-01T10:00' })],
      ['pusta nazwa', settings({ name: ' ' })],
      ['długi regulamin', settings({ rules: 'x'.repeat(10_001) })],
      ['liczba jako tekst', { ...settings(), maxTeams: '8' }],
    ];
    for (const [name, body] of bad) {
      assert.equal(await code(call(owner.cookie, 'POST', '/tournaments', body)), '400 INVALID_INPUT', name);
    }
    const past = await call<Tournament>(owner.cookie, 'POST', '/tournaments', settings({ registrationEndsAt: inDays(-1) }));
    assert.equal(await code(call(owner.cookie, 'POST', `/tournaments/${past.body.slug}/publish`)), '409 DEADLINE_PASSED');
  });

  test('zapisy: zgłasza kapitan pełnego składu, a decyzję widać tylko zainteresowanym', async () => {
    const { owner, path } = await published();
    const wolves = await squad('Wilki', 6);
    const small = await squad('Mali', 4);
    assert.equal(await code(register(path, small)), '409 TEAM_INCOMPLETE');
    assert.equal(await code(call(small.cookie, 'POST', `${path}/registrations`, { teamId: wolves.teamId })), '403 NOT_CAPTAIN');
    assert.equal(await code(call('', 'POST', `${path}/registrations`, { teamId: wolves.teamId })), '401 NOT_LOGGED_IN');

    const sent = await register(path, wolves);
    assert.equal(sent.status, 201);
    const [entry] = sent.body.registrations;
    assert.deepEqual([entry!.status, entry!.mine, entry!.players.length], ['pending', true, 6]);
    assert.equal(await code(register(path, wolves)), '409 ALREADY_REGISTERED');
    assert.equal((await call<Tournament>('', 'GET', path)).body.registrations.length, 0);
    assert.equal((await call<Tournament>(small.cookie, 'GET', path)).body.registrations.length, 0);

    const status = `${path}/registrations/${entry!.id}/status`;
    assert.equal(await code(call(wolves.cookie, 'PUT', status, { status: 'accepted' })), '403 NOT_OWNER');
    assert.equal(await code(call(owner.cookie, 'PUT', status, { status: 'pending' })), '400 INVALID_INPUT');
    assert.equal((await call(owner.cookie, 'PUT', status, { status: 'accepted' })).status, 200);
    const visible = (await call<Tournament>('', 'GET', path)).body;
    assert.deepEqual([visible.acceptedTeams, visible.registrations.length], [1, 1]);
  });

  test('zapisy: gracz tylko w jednej drużynie, odrzucenie go zwalnia', async () => {
    const { owner, path } = await published();
    const a = await squad('Alfa');
    const b = await squad('Beta');
    await run(db, "INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'substitute')", [b.teamId, a.ids[1]!]);
    const id = idOf((await register(path, a)).body, a);
    assert.equal(await code(register(path, b)), '409 PLAYER_TAKEN');
    assert.equal((await rows(db, 'SELECT id FROM registrations')).length, 1);

    const decide = (status: string) => call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status });
    await decide('rejected');
    assert.equal(await code(call(a.cookie, 'DELETE', `${path}/registrations/${id}`)), '409 REJECTED');
    assert.equal(await code(call(a.cookie, 'PUT', `${path}/registrations/${id}/roster`)), '409 REJECTED');
    assert.equal((await register(path, b)).status, 201);
    assert.equal(await code(decide('accepted')), '409 PLAYER_TAKEN');
  });

  test('zapisy: równoczesne zgłoszenia ze wspólnym graczem przyjmują jedną drużynę', async () => {
    const { path } = await published();
    const a = await squad('Alfa');
    const b = await squad('Beta');
    await run(db, "INSERT INTO team_members (team_id, user_id, role) VALUES (?, ?, 'substitute')", [b.teamId, a.ids[1]!]);
    const results = await Promise.all([register(path, a), register(path, b)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  });

  test('zapisy: skład zmienia się dopiero po odświeżeniu, także po terminie', async () => {
    const { owner, path } = await published();
    const team = await squad('Wilki', 6);
    const id = idOf((await register(path, team)).body, team);
    await run(db, 'DELETE FROM team_members WHERE user_id = ?', [team.ids[5]!]);
    const players = async () => (await call<Tournament>(team.cookie, 'GET', path)).body.registrations[0]!.players.length;
    assert.equal(await players(), 6);
    assert.equal((await call(owner.cookie, 'POST', `${path}/close-registration`)).status, 200);
    assert.equal((await call(team.cookie, 'PUT', `${path}/registrations/${id}/roster`)).status, 200);
    assert.equal(await players(), 5);
    assert.equal(await code(call(owner.cookie, 'PUT', `${path}/registrations/${id}/roster`)), '403 NOT_CAPTAIN');
  });

  test('zapisy: termin, limit miejsc, rozstawienie i wypisanie', async () => {
    const { owner, path } = await published(bracket(4));
    const squads: Squad[] = [];
    for (const name of ['A1', 'B2', 'C3', 'D4', 'E5']) squads.push(await squad(name));
    for (const team of squads) assert.equal((await register(path, team)).status, 201);
    const full = (await call<Tournament>(owner.cookie, 'GET', path)).body;
    const ids = squads.map((team) => idOf(full, team));
    const results = await Promise.all(ids.map((id) =>
      call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' })));
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 200, 200, 200, 409]);

    const accepted = async () => (await call<Tournament>('', 'GET', path)).body.registrations.map((entry) => entry.id);
    const reversed = (await accepted()).toReversed();
    const seed = (registrationIds: unknown) => call(owner.cookie, 'PUT', `${path}/seeds`, { registrationIds });
    assert.equal((await seed(reversed)).status, 200);
    assert.deepEqual(await accepted(), reversed);
    for (const wrong of [reversed.slice(1), [...reversed.slice(1), reversed[1]], ids, 'x']) {
      assert.equal(await code(seed(wrong)), '409 SEEDS_OUTDATED');
    }
    assert.equal(await code(call(owner.cookie, 'PUT', path, settings({ ...bracket(4), maxTeams: 3 }))), '400 INVALID_INPUT');

    const leaver = squads.find((team) => idOf(full, team) === reversed[0])!;
    assert.equal(await code(call(leaver.cookie, 'DELETE', `/teams/${leaver.teamId}`)), '409 TEAM_IN_TOURNAMENT');
    assert.equal((await call(leaver.cookie, 'DELETE', `${path}/registrations/${reversed[0]}`)).status, 200);
    assert.deepEqual(await accepted(), reversed.slice(1));
    assert.equal((await call(leaver.cookie, 'DELETE', `/teams/${leaver.teamId}`)).status, 204);

    await call(owner.cookie, 'POST', `${path}/close-registration`);
    assert.equal(await code(register(path, await squad('Spoznieni'))), '409 REGISTRATION_CLOSED');
    assert.equal((await call<Tournament>(owner.cookie, 'PUT', path, bracket(8))).body.registrationOpen, true);
  });

  test('limit nie spadnie poniżej liczby przyjętych', async () => {
    const { owner, path } = await published(bracket(5));
    for (const name of ['A1', 'B2', 'C3', 'D4', 'E5']) {
      const team = await squad(name);
      const id = idOf((await register(path, team)).body, team);
      await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
    }
    assert.equal(await code(call(owner.cookie, 'PUT', path, bracket(4))), '409 TOO_MANY_ACCEPTED');
  });

  test('turniejem zarządza tylko jego organizator i tylko przed startem', async () => {
    const { owner, path } = await published();
    const other = await organizer('inny');
    const team = await squad('Wilki');
    const id = idOf((await register(path, team)).body, team);
    const actions = (cookie: string) => [
      call(cookie, 'PUT', path, settings()),
      call(cookie, 'DELETE', path),
      call(cookie, 'POST', `${path}/close-registration`),
      call(cookie, 'PUT', `${path}/seeds`, { registrationIds: [] }),
      call(cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' }),
    ];
    for (const action of actions(other.cookie)) assert.equal(await code(action), '403 NOT_OWNER');
    await run(db, "UPDATE tournaments SET status = 'running'");
    for (const action of actions(owner.cookie)) assert.equal(await code(action), '409 ALREADY_STARTED');
    assert.equal(await code(call(team.cookie, 'DELETE', `${path}/registrations/${id}`)), '409 ALREADY_STARTED');
    await run(db, "UPDATE tournaments SET status = 'published'");
    assert.equal((await call(owner.cookie, 'DELETE', path)).status, 204);
    assert.deepEqual(await rows(db, 'SELECT * FROM registration_players'), []);
  });
});
