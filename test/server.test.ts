import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import express from 'express';
import mysql from 'mysql2/promise';
import { createApp } from '../src/server/app.ts';
import { loadConfig } from '../src/server/config.ts';
import type { Config } from '../src/server/config.ts';
import { createDb, migrate, rows, run, transaction } from '../src/server/db.ts';
import type { Db } from '../src/server/db.ts';
import { tournamentPage, withPreview } from '../src/server/page.ts';
import type { PlayerProfile, RankingEntry, TeamProfile } from '../src/shared/ranking.ts';
import type { PlayerStats } from '../src/shared/stats.ts';
import { runTurn } from '../src/server/reminders.ts';
import { withRcon } from '../src/server/rcon.ts';
import { execFileSync } from 'node:child_process';
import { fakeCs2 } from './fake-cs2.ts';
import { ACTIVE_DUTY } from '../src/shared/cs2.ts';
import type { Moderation, Notice, OrganizerRequest, Account, Invite, Person, Session, Team } from '../src/shared/api.ts';
import type { Archive, Tournament, TournamentSettings, TournamentSummary } from '../src/shared/tournament.ts';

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
  let discordSays = 204;
  let discordSent: { url: string; content: string }[] = [];

  const fakeSteam = (async (input: string, init?: RequestInit) => {
    if (input.includes('/api/webhooks/')) {
      const body = JSON.parse(String(init!.body));
      assert.deepEqual([body.allowed_mentions, init!.redirect], [{ parse: [] }, 'error']);
      discordSent.push({ url: input, content: body.content });
      return new Response(null, { status: discordSays });
    }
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
    assert.equal((await migrate(url!)).length, 15);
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
    discordSays = 204;
    discordSent = [];
    for (const table of ['tournaments', 'teams', 'sessions', 'users', 'bans', 'moderation_log']) await run(db, `DELETE FROM ${table}`);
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
    assert.equal(await code(upload(Buffer.from('<svg onload="x">'))), '400 INVALID_IMAGE');
    assert.equal(await code(upload(PNG, 'text/html')), '400 INVALID_IMAGE');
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
    inviteOnly: false,
    captainDates: true,
    registrationEndsAt: inDays(1),
    startsAt: inDays(2),
    stages: [
      { format: 'swiss', bestOf: 1, decidingBestOf: 3 },
      { format: 'single_elimination', bestOf: 3, finalBestOf: 3, thirdPlace: true },
    ],
    mapPool: null,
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
      ['65 drużyn', bracket(65)],
      ['grupa większa niż 16', settings({ maxTeams: 17, stages: [{ format: 'groups', bestOf: 1, groups: 1, advance: 1 }] })],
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
    assert.equal(await code(call(wolves.cookie, 'PUT', status, { status: 'accepted' })), '403 NOT_MANAGER');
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

  test('zaproszenia: link działa raz, omija koniec zapisów i przyjmuje od razu', async () => {
    const { owner, path } = await published({ ...bracket(4), inviteOnly: true });
    const [a, b, small] = [await squad('Alfa'), await squad('Beta'), await squad('Mali', 4)];
    const own = (method: string, suffix: string, data?: object) =>
      call<Tournament & { error: { code: string } }>(owner.cookie, method, path + suffix, data);
    assert.equal((await own('GET', '')).body.registrationOpen, false);
    assert.equal(await code(register(path, a)), '409 REGISTRATION_CLOSED');
    assert.equal(await code(call(a.cookie, 'POST', `${path}/invites`, { note: '' })), '403 NOT_MANAGER');
    assert.equal(await code(own('POST', '/invites', { note: 'x'.repeat(61) })), '400 INVALID_INPUT');

    await own('POST', '/invites', { note: 'Dla Alfy' });
    const { invites } = (await own('POST', '/invites', { note: '' })).body;
    assert.deepEqual(invites.map(({ note }) => note), ['Dla Alfy', '']);
    for (const cookie of ['', a.cookie]) assert.deepEqual((await call<Tournament>(cookie, 'GET', path)).body.invites, []);
    const link = `${path}/invites/${invites[0]!.token}`;
    const seen = await call<Record<string, unknown>>('', 'GET', link);
    assert.deepEqual([seen.status, seen.body.name, seen.body.organizer, seen.body.full], [200, settings().name, 'organizator', false]);
    assert.equal(await code(call('', 'GET', `${path}/invites/${'x'.repeat(22)}`)), '404 INVITE_NOT_FOUND');

    const accept = (team: Squad, teamId = team.teamId, target = link) =>
      call<Tournament & { error: { code: string } }>(team.cookie, 'POST', `${target}/accept`, { teamId });
    assert.equal(await code(call('', 'POST', `${link}/accept`, { teamId: a.teamId })), '401 NOT_LOGGED_IN');
    assert.equal(await code(accept(b, a.teamId)), '403 NOT_CAPTAIN');
    // Nieudana próba nie zużywa zaproszenia.
    assert.equal(await code(accept(small)), '409 TEAM_INCOMPLETE');
    const results = await Promise.all([accept(a), accept(b)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 404]);
    const state = (await own('GET', '')).body;
    assert.deepEqual([state.acceptedTeams, state.registrations[0]!.players.length, state.invites.length], [1, 5, 1]);
    assert.equal(await code(call('', 'GET', link)), '404 INVITE_NOT_FOUND');

    // Usunięte zaproszenie i zaproszenie z innego turnieju nie działają.
    const second = invites[1]!;
    const other = await call<Tournament>(owner.cookie, 'POST', '/tournaments', bracket(4));
    await call(owner.cookie, 'POST', `/tournaments/${other.body.slug}/publish`);
    assert.equal(await code(accept(b, b.teamId, `/tournaments/${other.body.slug}/invites/${second.token}`)), '404 INVITE_NOT_FOUND');
    assert.equal((await own('DELETE', `/invites/${second.id}`)).body.invites.length, 0);
    assert.equal(await code(accept(b, b.teamId, `${path}/invites/${second.token}`)), '404 INVITE_NOT_FOUND');
  });

  test('organizator dodaje drużynę: szukanie, limit, odrzucone i oczekujące', async () => {
    const { owner, path } = await published(bracket(4));
    const teams: Squad[] = [];
    for (const name of ['Wilki 100%', 'Wilki B', 'Rysie', 'Sowy', 'Kruki']) teams.push(await squad(name));
    const small = await squad('Wilczki', 3);
    const find = (cookie: string, q: string) => call<{ name: string; captain: string; players: number }[] & { error: { code: string } }>(cookie, 'GET', `/teams?q=${encodeURIComponent(q)}`);
    assert.equal(await code(find(teams[0]!.cookie, 'wilki')), '403 NOT_ORGANIZER');
    assert.equal(await code(find(owner.cookie, 'w')), '400 INVALID_INPUT');
    assert.deepEqual((await find(owner.cookie, 'wilk')).body.map(({ name }) => name), ['Wilki B', 'Wilki 100%']);
    assert.deepEqual((await find(owner.cookie, '0%')).body, [{ ...(await find(owner.cookie, '0%')).body[0]!, name: 'Wilki 100%', captain: 'Wilki 100%-kapitan', players: 5 }]);
    assert.equal((await find(owner.cookie, 'tag')).body.length, 6);

    const add = (teamId: unknown, cookie = owner.cookie) =>
      call<Tournament & { error: { code: string } }>(cookie, 'POST', `${path}/teams`, { teamId });
    assert.equal(await code(add(teams[0]!.teamId, teams[0]!.cookie)), '403 NOT_MANAGER');
    assert.equal(await code(add('1')), '400 INVALID_INPUT');
    assert.equal(await code(add(999_999)), '404 NOT_FOUND');
    assert.equal(await code(add(small.teamId)), '409 TEAM_INCOMPLETE');
    assert.equal((await call<Tournament>(owner.cookie, 'GET', path)).body.registrations.length, 0);

    // Czekająca i odrzucona drużyna przechodzą do przyjętych bez drugiego zgłoszenia.
    await register(path, teams[0]!);
    const rejected = idOf((await register(path, teams[1]!)).body, teams[1]!);
    await call(owner.cookie, 'PUT', `${path}/registrations/${rejected}/status`, { status: 'rejected' });
    await call(owner.cookie, 'POST', `${path}/close-registration`);
    for (const team of teams.slice(0, 4)) assert.equal((await add(team.teamId)).status, 201);
    assert.equal(await code(add(teams[0]!.teamId)), '409 ALREADY_REGISTERED');
    assert.equal(await code(add(teams[4]!.teamId)), '409 TOURNAMENT_FULL');
    const state = (await call<Tournament>('', 'GET', path)).body;
    assert.deepEqual(state.registrations.map((entry) => [entry.team.id, entry.players.length]), teams.slice(0, 4).map((team) => [team.teamId, 5]));

    // Kapitan może się wypisać, a po starcie nikogo już nie dodamy.
    assert.equal((await call(teams[3]!.cookie, 'DELETE', `${path}/registrations/${idOf(state, teams[3]!)}`)).status, 200);
    await add(teams[4]!.teamId);
    await call(owner.cookie, 'POST', `${path}/start`);
    assert.equal(await code(add(teams[3]!.teamId)), '409 ALREADY_STARTED');

    const draft = await call<Tournament>(owner.cookie, 'POST', '/tournaments', bracket(4));
    assert.equal(await code(call(owner.cookie, 'POST', `/tournaments/${draft.body.slug}/teams`, { teamId: small.teamId })), '409 NOT_PUBLISHED');
    assert.equal(await code(call(owner.cookie, 'POST', `/tournaments/${draft.body.slug}/invites`, { note: '' })), '409 NOT_PUBLISHED');
    assert.equal(await code(call(owner.cookie, 'POST', '/tournaments', { ...bracket(4), inviteOnly: 'tak' })), '400 INVALID_INPUT');
    assert.equal(await code(call(owner.cookie, 'POST', '/tournaments', { ...bracket(4), captainDates: 1 })), '400 INVALID_INPUT');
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
    const refused = await Promise.all(actions(other.cookie).map(code));
    assert.deepEqual(refused, refused.map((_, index) => (index === 1 ? '403 NOT_OWNER' : '403 NOT_MANAGER')));
    await run(db, "UPDATE tournaments SET status = 'running'");
    for (const action of actions(owner.cookie)) assert.equal(await code(action), '409 ALREADY_STARTED');
    assert.equal(await code(call(team.cookie, 'DELETE', `${path}/registrations/${id}`)), '409 ALREADY_STARTED');
    await run(db, "UPDATE tournaments SET status = 'published'");
    assert.equal((await call(owner.cookie, 'DELETE', path)).status, 204);
    assert.deepEqual(await rows(db, 'SELECT * FROM registration_players'), []);
  });

  const maps = (side: 'A' | 'B', bestOf = 1) => ({
    maps: ['Mirage', 'Nuke'].slice(0, (bestOf + 1) / 2)
      .map((map) => (side === 'A' ? { map, a: 13, b: 7 } : { map, a: 7, b: 13 })),
  });
  /** Turniej z przyjętymi drużynami, już po starcie. */
  async function running(count: number, body: TournamentSettings) {
    const { owner, path } = await published(body);
    const squads = new Map<number, Squad>();
    for (let i = 1; i <= count; i++) {
      const team = await squad(`Team${i}`);
      const id = idOf((await register(path, team)).body, team);
      await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
      squads.set(id, team);
    }
    const act = (cookie: string, method: string, suffix: string, data?: object) =>
      call<Tournament & { error: { code: string; message: string } }>(cookie, method, path + suffix, data);
    const own = (method: string, suffix: string, data?: object) => act(owner.cookie, method, suffix, data);
    const started = await own('POST', '/start');
    assert.equal(started.status, 200);
    const state = async () => (await own('GET', '')).body;
    const match = async (key: string, stage = 1) =>
      (await state()).play.find((entry) => entry.position === stage)!.matches.find((entry) => entry.key === key)!;
    /** Kapitanowie obu stron meczu. */
    const captains = async (key: string, stage = 1) => {
      const { teamA, teamB } = await match(key, stage);
      return { a: squads.get(teamA!)!.cookie, b: squads.get(teamB!)!.cookie };
    };
    return { owner, path, squads, act, own, state, match, captains };
  }
  const swissOnly = settings({ stages: [{ format: 'swiss', bestOf: 1, decidingBestOf: 1 }] });

  test('start: wymaga właściwej liczby drużyn i odrzuca oczekujące', async () => {
    const { owner, path } = await published(bracket(8));
    const squads = [];
    for (let i = 1; i <= 5; i++) {
      const team = await squad(`Team${i}`);
      squads.push(team);
      const id = idOf((await register(path, team)).body, team);
      if (i === 4) assert.equal(await code(call(owner.cookie, 'POST', `${path}/start`)), '409 WRONG_TEAM_COUNT');
      if (i < 5) await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
    }
    assert.equal(await code(call(squads[0]!.cookie, 'POST', `${path}/start`)), '403 NOT_MANAGER');
    assert.equal(await code(call(owner.cookie, 'POST', `${path}/rounds`, { pairs: [] })), '409 NOT_STARTED');
    const { body } = await call<Tournament>(owner.cookie, 'POST', `${path}/start`);
    assert.equal(body.status, 'running');
    assert.deepEqual(body.registrations.map((entry) => entry.status), ['accepted', 'accepted', 'accepted', 'accepted', 'rejected']);
    assert.equal(body.play[0]!.matches.length, 3);
    assert.equal(await code(call(owner.cookie, 'POST', `${path}/start`)), '409 ALREADY_STARTED');
    assert.equal(await code(call(owner.cookie, 'PUT', path, bracket(8))), '409 ALREADY_STARTED');
  });

  test('wynik: jeden kapitan zgłasza, drugi potwierdza', async () => {
    const { act, own, match, captains, path } = await running(4, bracket(4));
    const { a, b } = await captains('r1m1');
    const other = (await captains('r1m2')).a;
    const at = '/stages/1/matches/r1m1';
    assert.equal(await code(act(other, 'POST', `${at}/reports`, maps('A'))), '403 NOT_CAPTAIN');
    assert.equal(await code(act('', 'POST', `${at}/reports`, maps('A'))), '401 NOT_LOGGED_IN');
    assert.equal((await act(a, 'POST', `${at}/reports`, maps('A'))).status, 201);
    const first = (await match('r1m1')).report!;
    assert.deepEqual([first.side, first.disputed], ['A', false]);
    assert.equal(await code(act(a, 'POST', `${at}/confirm`, { reportId: first.id })), '403 OWN_REPORT');
    assert.equal(await code(act(b, 'POST', `${at}/reports`, maps('B'))), '409 ALREADY_REPORTED');

    // Autor poprawia zgłoszenie, zanim rywal potwierdził starą wersję.
    await act(a, 'POST', `${at}/reports`, { maps: [{ map: 'Nuke', a: 16, b: 14 }] });
    assert.equal(await code(act(b, 'POST', `${at}/confirm`, { reportId: first.id })), '409 REPORT_OUTDATED');
    const second = (await match('r1m1')).report!;
    // Zgłoszenia nie widać postronnym.
    for (const cookie of ['', other]) {
      assert.equal((await act(cookie, 'GET', '')).body.play[0]!.matches[0]!.report, null);
    }
    assert.equal((await act(b, 'POST', `${at}/confirm`, { reportId: second.id })).status, 200);
    const done = await match('r1m1');
    assert.deepEqual(done.result, { kind: 'played', maps: [{ map: 'Nuke', a: 16, b: 14 }] });
    assert.deepEqual([done.status, done.winner === done.teamA, done.report], ['finished', true, null]);
    assert.equal(await code(act(a, 'POST', `${at}/reports`, maps('A'))), '409 INVALID_STATE');

    const history = await call<{ action: string; actor: string }[]>(a, 'GET', `${path}/history`);
    assert.equal(history.status, 403);
    const entries = (await own('GET', '/history')).body as unknown as { action: string }[];
    assert.deepEqual(entries.map((entry) => entry.action), ['confirm', 'report', 'report', 'start']);
  });

  test('wynik: odrzuca niemożliwe mapy i nierozstrzygnięte serie', async () => {
    const { act, own, captains } = await running(4, settings({
      maxTeams: 4, stages: [{ format: 'single_elimination', bestOf: 3, finalBestOf: 3, thirdPlace: false }],
    }));
    const { a } = await captains('r1m1');
    const at = '/stages/1/matches/r1m1';
    const win = { map: 'Mirage', a: 13, b: 7 };
    const bad: object[] = [
      { maps: [win] },
      { maps: [win, { ...win, map: 'Nuke', a: 7, b: 13 }] },
      { maps: [win, win] },
      { maps: [win, { ...win, map: 'Dust 3' }] },
      { maps: [win, { map: 'Nuke', a: 13, b: 12 }] },
      { maps: [win, { map: 'Nuke', a: '13', b: 7 }] },
      { maps: [win, { ...win, map: 'Nuke' }, { ...win, map: 'Train' }] },
      { maps: [win, null] },
      { maps: [] },
      {},
    ];
    for (const body of bad) {
      assert.equal((await act(a, 'POST', `${at}/reports`, body)).status, 400, JSON.stringify(body));
      assert.equal((await own('PUT', `${at}/result`, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await act(a, 'POST', `${at}/reports`, { walkover: 'A' })).status, 400);
    assert.equal(await code(own('PUT', '/stages/1/matches/r2m1/result', maps('A', 3))), '409 INVALID_STATE');
    assert.equal(await code(own('PUT', '/stages/1/matches/r9m9/result', maps('A', 3))), '404 NOT_FOUND');
    assert.equal(await code(own('PUT', '/stages/7/matches/r1m1/result', maps('A', 3))), '404 NOT_FOUND');
  });

  test('veto: na zmianę, na żywo dla wszystkich, a wynik musi się z nim zgadzać', async () => {
    const { act, own, match, captains, squads } = await running(4, { ...bracket(4), mapPool: ACTIVE_DUTY });
    const { a, b } = await captains('r1m1');
    const other = (await captains('r1m2')).a;
    const at = '/stages/1/matches/r1m1';
    const move = (cookie: string, step: number, value: unknown) => act(cookie, 'POST', `${at}/veto`, { step, move: value });
    const [m1, m2, m3, m4, m5, m6, m7] = ACTIVE_DUTY as [string, string, string, string, string, string, string];

    assert.equal((await match('r2m1')).veto, null);
    const { teamA } = await match('r1m1');
    assert.equal(teamA, [...squads.keys()][0], 'zaczyna najwyżej rozstawiona');
    assert.equal(await code(move('', 0, m1)), '401 NOT_LOGGED_IN');
    assert.equal(await code(move(other, 0, m1)), '403 NOT_CAPTAIN');
    assert.equal(await code(move(b, 0, m1)), '403 NOT_YOUR_TURN');
    assert.equal(await code(move(a, 0, 'Train')), '400 INVALID_INPUT');
    assert.equal(await code(move(a, 0, null)), '400 INVALID_INPUT');
    assert.equal(await code(act(a, 'POST', `${at}/reports`, maps('A'))), '409 VETO_PENDING');

    // Podwójne kliknięcie nie zużywa drugiego bana.
    const clicks = await Promise.all([move(a, 0, m1), move(a, 0, m1)]);
    assert.deepEqual(clicks.map((click) => click.status).sort(), [200, 409]);
    await move(a, 1, m2);
    assert.equal(await code(move(b, 2, m1)), '400 INVALID_INPUT');
    assert.equal(await code(move(b, 1, m3)), '409 VETO_OUTDATED');
    const seen = (await act('', 'GET', '')).body.play[0]!.matches[0]!.veto!;
    assert.deepEqual([seen.steps.length, seen.next!.team, seen.available.length], [2, 'B', 5]);

    for (const [step, map] of [[2, m3], [3, m4], [4, m5]] as const) assert.equal((await move(b, step, map)).status, 200);
    // Organizator może ruszyć się za kapitana i cofnąć ruch.
    assert.equal((await own('POST', `${at}/veto`, { step: 5, move: m7 })).status, 200);
    assert.equal(await code(act(a, 'POST', `${at}/veto/undo`, { step: 6, keep: 5 })), '403 NOT_JUDGE');
    assert.equal(await code(own('POST', `${at}/veto/undo`, { step: 6, keep: 6 })), '400 INVALID_INPUT');
    assert.equal((await own('POST', `${at}/veto/undo`, { step: 6, keep: 5 })).status, 200);
    await move(a, 5, m6);
    assert.equal(await code(move(b, 6, m7)), '400 INVALID_INPUT');
    await move(b, 6, 'CT');
    assert.equal(await code(move(a, 7, m1)), '409 VETO_DONE');
    const { veto } = await match('r1m1');
    assert.deepEqual([veto!.next, veto!.maps], [null, [{ map: m7, pickedBy: null, startsCt: 'B' }]]);

    assert.equal(await code(act(a, 'POST', `${at}/reports`, { maps: [{ map: m1, a: 13, b: 7 }] })), '400 INVALID_INPUT');
    assert.equal((await act(a, 'POST', `${at}/reports`, { maps: [{ map: m7, a: 13, b: 7 }] })).status, 201);
    assert.equal(await code(own('POST', `${at}/veto/undo`, { step: 7, keep: 0 })), '409 NO_VETO');
    // Decyzja organizatora nie wymaga veta.
    assert.equal((await own('PUT', '/stages/1/matches/r1m2/result', maps('A'))).status, 200);
    assert.equal((await match('r1m2')).veto, null);
    const history = (await own('GET', '/history')).body as unknown as { action: string }[];
    assert.deepEqual(history.map((entry) => entry.action), ['result', 'report', 'veto_undo', 'veto', 'start']);
  });

  test('veto znika, gdy korekta zmienia drużyny w meczu, a zostaje po resecie wyniku', async () => {
    const { act, own, match, captains } = await running(4, { ...bracket(4), mapPool: ACTIVE_DUTY });
    for (const key of ['r1m1', 'r1m2']) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    const final = '/stages/1/matches/r2m1';
    const before = await match('r2m1');
    const { a, b } = await captains('r2m1');
    const starter = before.veto!.next!.team === 'A' ? a : b;
    assert.equal((await act(starter, 'POST', `${final}/veto`, { step: 0, move: 'Nuke' })).status, 200);
    await own('PUT', `${final}/result`, maps('A'));
    await own('POST', `${final}/reset`);
    assert.equal((await match('r2m1')).veto!.steps.length, 1);
    assert.equal((await own('PUT', '/stages/1/matches/r1m1/result', maps('B'))).status, 200);
    const after = await match('r2m1');
    assert.notDeepEqual([after.teamA, after.teamB], [before.teamA, before.teamB]);
    assert.equal(after.veto!.steps.length, 0);
  });

  test('pula map: siedem różnych z listy albo brak veta', async () => {
    const owner = await organizer();
    const create = (mapPool: unknown) => call<Tournament>(owner.cookie, 'POST', '/tournaments', { ...settings(), mapPool });
    for (const bad of [[], ACTIVE_DUTY.slice(1), [...ACTIVE_DUTY.slice(1), 'Dust 3'], [...ACTIVE_DUTY.slice(1), 'Nuke'], 'Nuke']) {
      assert.equal((await create(bad)).status, 400, JSON.stringify(bad));
    }
    assert.deepEqual((await create(ACTIVE_DUTY.toReversed())).body.mapPool, ACTIVE_DUTY);
    assert.equal((await create(null)).body.mapPool, null);
  });

  test('spór rozstrzyga organizator', async () => {
    const { act, own, match, captains } = await running(4, bracket(4));
    const { a, b } = await captains('r1m1');
    const at = '/stages/1/matches/r1m1';
    await act(a, 'POST', `${at}/reports`, maps('A'));
    const { id } = (await match('r1m1')).report!;
    assert.equal(await code(act(b, 'POST', `${at}/dispute`, { reportId: id, note: ' ' })), '400 INVALID_INPUT');
    assert.equal((await act(b, 'POST', `${at}/dispute`, { reportId: id, note: 'To my wygraliśmy' })).status, 200);
    assert.deepEqual([(await match('r1m1')).report!.disputed, (await match('r1m1')).report!.note], [true, 'To my wygraliśmy']);
    assert.equal(await code(act(b, 'POST', `${at}/confirm`, { reportId: id })), '409 REPORT_OUTDATED');
    assert.equal(await code(act(a, 'POST', `${at}/reports`, maps('A'))), '409 DISPUTED');
    assert.equal(await code(act(a, 'PUT', `${at}/result`, maps('A'))), '403 NOT_JUDGE');
    assert.equal((await own('PUT', `${at}/result`, { walkover: 'B' })).status, 200);
    const done = await match('r1m1');
    assert.deepEqual([done.winner === done.teamB, done.report], [true, null]);
    assert.deepEqual(await rows(db, 'SELECT status FROM result_reports'), [{ status: 'superseded' }]);
  });

  test('korekta: zgłoszony mecz zależny blokuje, reset odblokowuje', async () => {
    const { act, own, match, captains } = await running(4, bracket(4));
    await own('PUT', '/stages/1/matches/r1m1/result', maps('A'));
    await own('PUT', '/stages/1/matches/r1m2/result', maps('A'));
    const { a } = await captains('r2m1');
    await act(a, 'POST', '/stages/1/matches/r2m1/reports', maps('A'));
    const blocked = await own('PUT', '/stages/1/matches/r1m1/result', maps('B'));
    assert.equal(blocked.body.error.code, 'DEPENDENT_STARTED');
    assert.match(blocked.body.error.message, /runda 2, mecz 1/);
    assert.equal((await own('POST', '/stages/1/matches/r2m1/reset')).status, 200);
    assert.equal((await match('r2m1')).report, null);
    assert.equal((await own('PUT', '/stages/1/matches/r1m1/result', maps('B'))).status, 200);
    assert.equal((await match('r2m1')).teamA, (await match('r1m1')).teamB);
  });

  test('cały turniej: Swiss, playoffy, wycofanie, korekta i podium', async () => {
    const { act, own, state, match, captains, path } = await running(8, settings());
    /** Rozgrywa otwarte mecze: zgłasza kapitan A, potwierdza kapitan B. */
    const playOpen = async (stage: number) => {
      const open = (await state()).play.find((entry) => entry.position === stage)!.matches.filter((entry) => entry.status === 'ready');
      for (const { key, bestOf } of open) {
        const { a, b } = await captains(key, stage);
        const at = `/stages/${stage}/matches/${key}`;
        assert.equal((await act(a, 'POST', `${at}/reports`, maps('A', bestOf))).status, 201);
        const { id } = (await match(key, stage)).report!;
        assert.equal((await act(b, 'POST', `${at}/confirm`, { reportId: id })).status, 200);
      }
    };
    const publish = async (scheduledAt: string | null = null) => {
      const { proposal } = await state();
      return own('POST', '/rounds', { pairs: proposal!.pairs, scheduledAt });
    };

    assert.equal((await act('', 'GET', '')).body.proposal, null);
    const time = inDays(3);
    assert.equal((await publish(time)).status, 200);
    assert.equal((await match('r1m4')).scheduledAt, time);
    assert.equal(await code(own('POST', '/rounds', { pairs: [] })), '409 INVALID_STATE');
    await playOpen(1);
    const mixed = (await state()).proposal!.pairs;
    const crossed = [[mixed[0]![0], mixed[2]![0]], [mixed[0]![1], mixed[2]![1]], mixed[1], mixed[3]];
    assert.equal(await code(own('POST', '/rounds', { pairs: crossed })), '400 INVALID_PAIRING');

    // Korekta w pierwszej rundzie usuwa opublikowaną, ale nierozpoczętą drugą.
    await publish(time);
    await own('PUT', '/stages/1/matches/r1m1/result', maps('B'));
    assert.equal((await state()).proposal!.round, 2);
    assert.equal((await rows(db, "SELECT * FROM match_schedule WHERE match_key LIKE 'r2%'")).length, 0);
    await publish();
    await playOpen(1);

    // Drużyna 1:1 wycofuje się i przegrywa decydujący mecz.
    const quitter = (await state()).play[0]!.standings.find((row) => row.wins === 1)!.team;
    assert.equal((await own('PUT', `/registrations/${quitter}/withdrawal`, { withdrawn: true })).status, 200);
    await publish();
    await playOpen(1);
    const after = await state();
    const row = after.play[0]!.standings.find((entry) => entry.team === quitter)!;
    assert.deepEqual([row.wins, row.losses, row.status], [1, 2, 'eliminated']);
    assert.equal(after.registrations.find((entry) => entry.id === quitter)!.withdrawn, true);
    assert.equal(after.nextSeeds!.length, 4);

    assert.equal(await code(own('POST', '/next-stage', { registrationIds: [...after.nextSeeds!.slice(1), quitter] })), '400 INVALID_CONFIG');
    const order = after.nextSeeds!.toReversed();
    assert.equal((await own('POST', '/next-stage', { registrationIds: order })).status, 200);
    assert.equal((await match('r1m1', 2)).teamA, order[0]);

    // Zmiana awansujących kasuje nietknięte playoffy, a rozpoczęte ją blokują.
    const last = (await state()).play[0]!.matches.findLast((entry) => entry.round === 3 && !entry.automatic)!;
    const flip = (side: 'A' | 'B') => own('PUT', `/stages/1/matches/${last.key}/result`, maps(side, last.bestOf));
    const flipped = await flip('B');
    assert.equal(flipped.status, 200);
    assert.equal(flipped.body.play.length, 1);
    await flip('A');
    await own('POST', '/next-stage', { registrationIds: (await state()).nextSeeds });
    await playOpen(2);
    assert.equal(await code(flip('B')), '409 NEXT_STAGE_STARTED');
    assert.equal((await state()).status, 'running');
    await playOpen(2);
    const end = await state();
    assert.equal(end.status, 'finished');
    assert.ok(end.play[1]!.matches.every((entry) => entry.status === 'finished'));

    // Po zakończeniu organizator nadal może poprawić finał.
    assert.equal((await own('PUT', '/stages/2/matches/r2m1/result', { walkover: 'B' })).status, 200);
    assert.equal((await own('POST', '/stages/2/matches/r2m1/reset')).body.status, 'running');
    assert.equal((await call('', 'GET', path)).status, 200);
  });

  test('Double Elimination: spadek, blokada korekty, trzecie miejsce i playoffy po grupach', async () => {
    const stage = { format: 'double_elimination' as const, bestOf: 1 as const, finalBestOf: 5 as const };
    const { own, state, match } = await running(4, settings({ maxTeams: 4, stages: [stage] }));
    assert.deepEqual((await state()).stages, [stage]);
    const result = (key: string, side: 'A' | 'B') => own('PUT', `/stages/1/matches/${key}/result`, maps(side));
    for (const key of ['r1m1', 'r1m2']) await result(key, 'A');
    const { teamB: dropped } = await match('r1m1');
    assert.deepEqual([(await match('l1m1')).teamA, (await match('l1m1')).bracket, (await match('r1m1')).bracket], [dropped, 'lower', 'upper']);
    await result('l1m1', 'A');
    const blocked = await result('r1m1', 'B');
    assert.equal(blocked.body.error.code, 'DEPENDENT_STARTED');
    assert.match(blocked.body.error.message, /: drabinka przegranych, runda 1, mecz 1\.$/);
    await result('r2m1', 'A');
    await result('l2m1', 'B');
    assert.equal((await state()).status, 'running');
    assert.equal((await match('final')).bestOf, 5);
    const end = await own('PUT', '/stages/1/matches/final/result', { walkover: 'B' });
    assert.equal(end.body.status, 'finished');
    assert.equal((await match('final')).winner, dropped);
    assert.match((await result('l1m1', 'B')).body.error.message, /drabinka przegranych, runda 2, mecz 1, wielki finał/);

    const owner = await organizer('drugi');
    const create = (stages: object[]) => call<Tournament>(owner.cookie, 'POST', '/tournaments', { ...settings(), stages });
    const groups = { format: 'groups', bestOf: 1, groups: 2, advance: 2 };
    assert.deepEqual((await create([groups, stage])).body.stages, [groups, stage]);
    for (const bad of [[stage, stage], [stage, groups], [{ ...stage, bestOf: 5 }]]) assert.equal((await create(bad)).status, 400);
  });

  test('playoffy Double Elimination po Swiss', async () => {
    const { own, state } = await running(8, settings({
      stages: [{ format: 'swiss', bestOf: 1, decidingBestOf: 1 }, { format: 'double_elimination', bestOf: 1, finalBestOf: 1 }],
    }));
    for (let step = 0; (await state()).status !== 'finished'; step++) {
      assert.ok(step < 20, 'turniej się nie kończy');
      const { proposal, nextSeeds, play } = await state();
      if (proposal) await own('POST', '/rounds', { pairs: proposal.pairs });
      if (nextSeeds) await own('POST', '/next-stage', { registrationIds: nextSeeds });
      for (const { position, matches } of play) {
        for (const { key, status } of matches) if (status === 'ready') await own('PUT', `/stages/${position}/matches/${key}/result`, maps('A'));
      }
    }
    assert.deepEqual([(await state()).play[1]!.format, (await state()).play[1]!.matches.length], ['double_elimination', 6]);
  });

  const groupStage = (groups: number, advance: number, playoffs = true, maxTeams = 8) => settings({
    maxTeams,
    stages: [{ format: 'groups', bestOf: 1, groups, advance }, ...(playoffs ? bracket(maxTeams).stages : [])],
  });

  test('grupy: odrzuca układy, których nie da się rozegrać', async () => {
    const owner = await organizer();
    const create = (body: object) => call<Tournament & { error: { code: string } }>(owner.cookie, 'POST', '/tournaments', body);
    for (const [name, body] of [
      ['za małe grupy', groupStage(3, 2)],
      ['awansują wszyscy', groupStage(2, 4)],
      ['za mało do playoffów', groupStage(2, 1)],
      ['zero grup', groupStage(0, 1)],
      ['ułamek', groupStage(1.5, 2)],
      ['dwóch zwycięzców bez playoffów', groupStage(2, 2, false)],
      ['tekst', groupStage('2' as unknown as number, 2)],
    ] as const) {
      assert.equal(await code(create(body)), '400 INVALID_INPUT', name);
    }
    const { body } = await create(groupStage(2, 2));
    assert.deepEqual(body.stages, groupStage(2, 2).stages);
  });

  test('cały turniej: grupy, korekty, playoffy i podium', async () => {
    const { act, own, state, match, captains } = await running(8, groupStage(2, 2));
    const stage = (await state()).play[0]!;
    assert.deepEqual([stage.format, stage.matches.length, stage.standings.length], ['groups', 12, 8]);
    assert.deepEqual([stage.matches[0]!.group, stage.standings[7]!.group], [1, 2]);
    assert.equal(await code(own('POST', '/rounds', { pairs: [] })), '409 NOT_SWISS');
    assert.equal(await code(own('POST', '/next-stage', { registrationIds: [] })), '409 INVALID_STATE');

    // Wynik zgłasza i potwierdza kapitan, resztę wpisuje organizator: wygrywa wyżej rozstawiony.
    const { a, b } = await captains('g1r1m1');
    await act(a, 'POST', '/stages/1/matches/g1r1m1/reports', maps('A'));
    assert.equal((await act(b, 'POST', '/stages/1/matches/g1r1m1/confirm', { reportId: (await match('g1r1m1')).report!.id })).status, 200);
    const better = (entry: { teamA: number | null; teamB: number | null }) => (entry.teamA! < entry.teamB! ? 'A' : 'B') as 'A' | 'B';
    for (const entry of stage.matches.slice(1)) {
      assert.equal((await own('PUT', `/stages/1/matches/${entry.key}/result`, maps(better(entry)))).status, 200);
    }
    const ready = await state();
    const seeds = ready.play[0]!.standings.map((row) => row.team);
    assert.deepEqual([ready.status, ready.proposal], ['running', null]);
    assert.deepEqual(ready.nextSeeds, [seeds[0], seeds[4], seeds[1], seeds[5]]);
    assert.equal((await act('', 'GET', '')).body.nextSeeds, null);
    const start = async () => own('POST', '/next-stage', { registrationIds: (await state()).nextSeeds });
    assert.equal((await start()).status, 200);
    assert.deepEqual([(await match('r1m1', 2)).teamA, (await match('r1m1', 2)).teamB], [seeds[0], seeds[5]]);

    // Mecz pierwszej drużyny grupy A z drugą: zmiana kolejności kasuje nietknięte playoffy.
    const decider = stage.matches.find((entry) => entry.group === 1 && [entry.teamA, entry.teamB].every((team) => seeds.slice(0, 2).includes(team!)))!;
    const set = (side: 'A' | 'B') => own('PUT', `/stages/1/matches/${decider.key}/result`, maps(side));
    const other = better(decider) === 'A' ? 'B' : 'A';
    // Ta sama kolejność niczego nie rusza.
    assert.equal((await set(better(decider))).body.play.length, 2);
    const swapped = await set(other);
    assert.deepEqual([swapped.status, swapped.body.play.length, swapped.body.nextSeeds![0]], [200, 1, seeds[1]]);

    // Gdy playoffy ruszyły, sama kolejność ich nie rusza, ale zmiana awansujących jest odrzucana.
    await start();
    await own('PUT', '/stages/2/matches/r1m1/result', maps('A'));
    assert.equal((await set(better(decider))).body.play.length, 2);
    const third = stage.matches.find((entry) => entry.group === 1 && [entry.teamA, entry.teamB].every((team) => seeds.slice(1, 3).includes(team!)))!;
    const upset = maps(better(third) === 'A' ? 'B' : 'A');
    assert.equal(await code(own('PUT', `/stages/1/matches/${third.key}/result`, upset)), '409 NEXT_STAGE_STARTED');
    assert.equal(await code(own('POST', `/stages/1/matches/${third.key}/reset`)), '409 NEXT_STAGE_STARTED');

    await own('PUT', '/stages/2/matches/r1m2/result', maps('A'));
    assert.equal((await own('PUT', '/stages/2/matches/r2m1/result', maps('A'))).body.status, 'finished');
  });

  test('grupa GSL, a najwyżej rozstawieni dochodzą dopiero w playoffach', async () => {
    const stages = [
      { format: 'group_brackets' as const, elimination: 'double' as const, openingBestOf: 1 as const, bestOf: 1 as const, groups: 1, advance: 2 },
      { ...bracket(4).stages[0]!, joining: 2 },
    ];
    const invalidStages = async (changes: object, index = 0) =>
      code(call((await organizer()).cookie, 'POST', '/tournaments', settings({ maxTeams: 6, stages: stages.map((stage, i) => (i === index ? { ...stage, ...changes } : stage)) as never })));
    for (const changes of [{ advance: 5 }, { elimination: 'x' }, { groups: 0 }, { joining: 2 }]) assert.equal(await invalidStages(changes), '400 INVALID_INPUT');
    assert.equal(await invalidStages({ joining: -1 }, 1), '400 INVALID_INPUT');

    const { own, state, squads } = await running(6, settings({ maxTeams: 6, stages }));
    const [first, second, ...others] = [...squads.keys()];
    const started = await state();
    assert.deepEqual(started.stages, stages);
    assert.deepEqual(started.play[0]!.standings.map((row) => row.team), others);
    assert.deepEqual(started.play[0]!.matches.map(({ key }) => key), ['g1r1m1', 'g1r1m2', 'g1r2m1', 'g1l1m1', 'g1l2m1']);
    assert.equal(await code(own('PUT', `/registrations/${first}/withdrawal`, { withdrawn: true })), '409 NOT_PLAYING_YET');
    const set = (position: number, key: string, side: 'A' | 'B') => own('PUT', `/stages/${position}/matches/${key}/result`, maps(side));
    for (const key of ['g1r1m1', 'g1r1m2', 'g1r2m1', 'g1l1m1', 'g1l2m1']) assert.equal((await set(1, key, 'A')).status, 200, key);
    const table = (await state()).play[0]!.standings;
    assert.deepEqual(table.map(({ place, status, wins, losses }) => [place, status, wins, losses]),
      [[1, 'advanced', 2, 0], [2, 'advanced', 2, 1], [3, 'eliminated', 1, 2], [4, 'eliminated', 0, 2]]);
    const { nextSeeds } = await state();
    assert.deepEqual(nextSeeds, [first, second, table[0]!.team, table[1]!.team]);
    const kinds = async (team: number) => (await rows<{ kind: string }>(db,
      'SELECT kind FROM notifications WHERE user_id = ? ORDER BY id', [squads.get(team)!.ids[1]!])).map(({ kind }) => kind);
    await own('POST', '/next-stage', { registrationIds: nextSeeds });
    assert.ok((await kinds(first!)).includes('enter') && !(await kinds(first!)).includes('advance'));
    assert.ok((await kinds(table[0]!.team)).includes('advance') && !(await kinds(table[0]!.team)).includes('enter'));

    // Korekta, która zmienia awansujących, cofa nietknięte playoffy.
    assert.equal((await set(1, 'g1l2m1', 'B')).body.play.length, 1);
    await set(1, 'g1l2m1', 'A');
    await own('POST', '/next-stage', { registrationIds: nextSeeds });
    for (const key of ['r1m1', 'r1m2', 'r2m1']) await set(2, key, 'A');
    assert.equal((await state()).status, 'finished');
    const ranking = (await call<RankingEntry[]>('', 'GET', '/rankings/teams')).body;
    assert.deepEqual([ranking[0]!.id, ranking[0]!.points], [squads.get(first!)!.teamId, 60]);
    const last = (await call<TeamProfile>('', 'GET', `/teams/${squads.get(table[3]!.team)!.teamId}/profile`)).body.history[0]!;
    assert.deepEqual([last.place, last.teams], [{ from: 6, to: 6 }, 6]);
  });

  test('trzy fazy: grupy, Swiss i playoffy z korektami wstecz', async () => {
    const stages = [
      { format: 'groups' as const, bestOf: 1 as const, groups: 4, advance: 2 },
      { format: 'swiss' as const, bestOf: 1 as const, decidingBestOf: 1 as const },
      ...bracket(4).stages,
    ];
    const { own, act, state } = await running(12, settings({ maxTeams: 12, stages }));
    assert.deepEqual((await state()).stages, stages);
    const view = async (position: number) => (await state()).play.find((entry) => entry.position === position);
    const set = (position: number, key: string, side: 'A' | 'B') => own('PUT', `/stages/${position}/matches/${key}/result`, maps(side));
    const playAll = async (position: number) => {
      for (const { key, status } of (await view(position))!.matches) if (status === 'ready') assert.equal((await set(position, key, 'A')).status, 200);
    };
    const next = async () => own('POST', '/next-stage', { registrationIds: (await state()).nextSeeds });
    const playSwiss = async () => {
      while ((await state()).proposal) {
        assert.equal((await own('POST', '/rounds', { pairs: (await state()).proposal!.pairs })).status, 200);
        await playAll(2);
      }
    };

    await playAll(1);
    assert.equal((await state()).nextSeeds!.length, 8);
    assert.equal((await act('', 'GET', '')).body.nextSeeds, null);
    const started = await next();
    assert.deepEqual([started.body.play.map((entry) => entry.format), started.body.nextSeeds, started.body.proposal!.round], [['groups', 'swiss'], null, 1]);
    await playSwiss();
    // Playoffy startują z tabeli Swiss, a nie z grup.
    const swiss = (await view(2))!;
    const seeds = swiss.standings.filter((row) => row.status === 'advanced').map((row) => row.team);
    assert.deepEqual((await state()).nextSeeds, seeds);
    assert.equal((await next()).body.play.length, 3);
    assert.equal(await code(own('POST', '/rounds', { pairs: [] })), '409 NOT_SWISS');
    assert.equal(await code(own('POST', '/next-stage', { registrationIds: seeds })), '409 NO_NEXT_STAGE');

    // Zmiana awansu ze Swiss kasuje tylko nietknięte playoffy.
    const last = swiss.matches.at(-1)!;
    const dropped = await set(2, last.key, 'B');
    assert.deepEqual([dropped.status, dropped.body.play.length], [200, 2]);
    await set(2, last.key, 'A');
    await next();
    await set(3, 'r1m1', 'A');
    assert.equal(await code(set(2, last.key, 'B')), '409 NEXT_STAGE_STARTED');

    // Wynik z grup, który zmienia awans, blokują mecze obu późniejszych faz.
    const table = (await view(1))!;
    const [, second, third] = table.standings.filter((row) => row.group === 1).map((row) => row.team);
    const decider = table.matches.find((entry) => [second, third].includes(entry.teamA!) && [second, third].includes(entry.teamB!))!;
    assert.equal(await code(own('POST', `/stages/1/matches/${decider.key}/reset`)), '409 NEXT_STAGE_STARTED');
    assert.equal((await state()).play.length, 3);

    const quitter = (await view(3))!.matches.find((entry) => entry.key === 'r1m2')!.teamA!;
    await own('PUT', `/registrations/${quitter}/withdrawal`, { withdrawn: true });
    assert.equal((await set(3, 'r2m1', 'A')).body.status, 'finished');
  });

  test('układ faz: najwyżej trzy, drabinka na końcu i pasujące liczby drużyn', async () => {
    const owner = await organizer();
    const swiss = { format: 'swiss', bestOf: 1, decidingBestOf: 1 };
    const groups = { format: 'groups', bestOf: 1, groups: 4, advance: 2 };
    const [playoffs] = bracket(4).stages;
    const create = (stages: unknown[], maxTeams = 16) =>
      call<Tournament & { error: { code: string } }>(owner.cookie, 'POST', '/tournaments', { ...settings(), maxTeams, stages });
    for (const [name, stages, maxTeams] of [
      ['brak faz', []],
      ['cztery fazy', [groups, groups, swiss, playoffs], 64],
      ['drabinka w środku', [swiss, playoffs, swiss]],
      ['sześć drużyn w Swiss', [{ ...groups, groups: 3 }, swiss, playoffs]],
      ['trzeci Swiss z czterema', [swiss, swiss, swiss]],
      ['za mało do dwóch Swiss', [swiss, swiss, playoffs], 8],
      ['kilku zwycięzców ostatnich grup', [swiss, { ...groups, groups: 2 }]],
    ] as const) {
      assert.equal(await code(create([...stages], maxTeams)), '400 INVALID_INPUT', name);
    }
    for (const stages of [[swiss, swiss, playoffs], [groups, swiss, playoffs], [swiss, { ...groups, groups: 2, advance: 1 }]]) {
      assert.deepEqual((await create(stages)).body.stages, stages);
    }
  });

  test('jedna grupa bez playoffów: kończy się tabelą, a wycofanie daje walkowery', async () => {
    const { own, state } = await running(5, groupStage(1, 1, false));
    const { matches, standings } = (await state()).play[0]!;
    assert.equal(matches.length, 10);
    const out = standings[4]!.team;
    await own('PUT', `/registrations/${out}/withdrawal`, { withdrawn: true });
    for (const { key, teamA, teamB } of matches) {
      if (teamA !== out && teamB !== out) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    }
    const end = await state();
    assert.deepEqual([end.status, end.nextSeeds], ['finished', null]);
    const last = end.play[0]!.standings.at(-1)!;
    assert.deepEqual([last.team, last.wins, last.losses, last.roundDiff], [out, 0, 4, 0]);
    assert.deepEqual(end.play[0]!.standings.map((row) => row.status), ['advanced', 'eliminated', 'eliminated', 'eliminated', 'eliminated']);
  });

  test('wycofanie: zamyka zgłoszony mecz i da się cofnąć', async () => {
    const { act, own, match, captains, state } = await running(4, bracket(4));
    const { a } = await captains('r1m1');
    const { teamA } = await match('r1m1');
    await act(a, 'POST', '/stages/1/matches/r1m1/reports', maps('A'));
    const withdraw = (withdrawn: unknown) => own('PUT', `/registrations/${teamA}/withdrawal`, { withdrawn });
    assert.equal(await code(withdraw('tak')), '400 INVALID_INPUT');
    assert.equal(await code(act(a, 'PUT', `/registrations/${teamA}/withdrawal`, { withdrawn: true })), '403 NOT_MANAGER');
    await withdraw(true);
    const out = await match('r1m1');
    assert.deepEqual([out.automatic, out.winner === out.teamB, out.report], [true, true, null]);
    assert.equal(await code(withdraw(true)), '409 INVALID_STATE');
    await withdraw(false);
    assert.equal((await match('r1m1')).status, 'live');
    assert.equal((await state()).registrations.some((entry) => entry.withdrawn), false);
    assert.equal((await act(a, 'POST', '/stages/1/matches/r1m1/reports', maps('A'))).status, 201);
  });

  test('równoczesne potwierdzenie i spór: wygrywa jedno', async () => {
    const { act, match, captains } = await running(4, bracket(4));
    const { a, b } = await captains('r1m1');
    const at = '/stages/1/matches/r1m1';
    await act(a, 'POST', `${at}/reports`, maps('A'));
    const { id } = (await match('r1m1')).report!;
    const results = await Promise.all([
      act(b, 'POST', `${at}/confirm`, { reportId: id }),
      act(b, 'POST', `${at}/dispute`, { reportId: id, note: 'nie' }),
    ]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  });

  test('terminy: ustawia i kasuje tylko organizator; sam Swiss też się kończy', async () => {
    const { act, own, match, captains, state } = await running(8, swissOnly);
    while ((await state()).status !== 'finished') {
      const { proposal } = await state();
      assert.equal((await own('POST', '/rounds', { pairs: proposal!.pairs })).status, 200);
      if (proposal!.round === 1) {
        const at = '/stages/1/matches/r1m1/schedule';
        const { a } = await captains('r1m1');
        assert.equal(await code(act(a, 'PUT', at, { scheduledAt: inDays(1) })), '403 NOT_JUDGE');
        assert.equal(await code(own('PUT', at, { scheduledAt: 'jutro' })), '400 INVALID_INPUT');
        const time = inDays(1);
        await own('PUT', at, { scheduledAt: time });
        assert.equal((await match('r1m1')).scheduledAt, time);
        await own('PUT', at, { scheduledAt: null });
        assert.equal((await match('r1m1')).scheduledAt, null);
      }
      for (const { key, status } of (await state()).play[0]!.matches) {
        if (status === 'ready') await own('PUT', `/stages/1/matches/${key}/result`, { walkover: 'A' });
      }
    }
    const end = await state();
    assert.deepEqual([end.play[0]!.matches.length, end.proposal, end.nextSeeds], [10, null, null]);
  });

  test('podgląd linku: opublikowany turniej tak, szkic nie, a nazwa nie wstrzyknie HTML', async () => {
    const index = join(await mkdtemp(join(tmpdir(), 'podglad-')), 'index.html');
    const plain = '<head><title>Do Trzynastu</title></head>';
    await writeFile(index, plain);
    const pages = express().get('/turnieje/:slug{/:tab}', tournamentPage(db, index, ORIGIN));
    const address = await new Promise<string>((resolve) => {
      const server = pages.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`));
      servers.push(server);
    });
    const page = async (path: string) => (await fetch(address + path)).text();

    const { owner, path } = await published(settings({ name: '<script>"Puchar" $& \'26' }));
    const link = path.replace('/tournaments/', '/turnieje/');
    for (const html of [await page(link), await page(`${link}/mecze`)]) {
      assert.ok(!html.includes('<script>'));
      assert.match(html, /og:title" content="&#60;script&#62;&#34;Puchar&#34; \$&#38; &#39;26"/);
      assert.match(html, /og:description" content="Zapisy otwarte · 0\/8 drużyn · start /);
      assert.ok(html.includes(`${ORIGIN}${link}"`));
    }
    const draft = await call<Tournament>(owner.cookie, 'POST', '/tournaments', settings({ name: 'Tajny' }));
    assert.equal(await page(`/turnieje/${draft.body.slug}`), plain);
    assert.equal(await page('/turnieje/nie-ma'), plain);
    await run(db, "UPDATE tournaments SET hidden_reason = 'x'");
    assert.equal(await page(link), plain);
    assert.equal(await page('/turnieje/%27%20OR%201'), plain);
  });

  test('profil drużyny pokazuje tylko turnieje, do których ją przyjęto', async () => {
    const { owner, path } = await published();
    const team = await squad('Wilki');
    const id = idOf((await register(path, team)).body, team);
    const shown = async () => (await call<TeamProfile>('', 'GET', `/teams/${team.teamId}/profile`)).body.history.map((entry) => entry.name);
    assert.deepEqual(await shown(), []);
    await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
    assert.deepEqual(await shown(), ['Zimowy Puchar Łodzi']);
  });

  test('zakleszczone transakcje są ponawiane, a nie odrzucane', async () => {
    const [first, second] = [await user('pierwszy'), await user('drugi')];
    let attempts = 0;
    let waiting = 2;
    let release = () => {};
    const bothLocked = new Promise<void>((resolve) => { release = resolve; });
    // Każda blokuje swój wiersz i sięga po wiersz drugiej: jedna musi zostać przerwana.
    const cross = (own: number, other: number) => transaction(db, async (tx) => {
      attempts++;
      await run(tx, "UPDATE users SET nick = CONCAT(nick, '1') WHERE id = ?", [own]);
      if (--waiting === 0) release();
      await bothLocked;
      await run(tx, "UPDATE users SET nick = CONCAT(nick, '2') WHERE id = ?", [other]);
    });
    await Promise.all([cross(first.id, second.id), cross(second.id, first.id)]);
    assert.equal(attempts, 3);
    const nicks = await rows<{ nick: string }>(db, 'SELECT nick FROM users ORDER BY id');
    assert.deepEqual(nicks.map(({ nick }) => nick.replace(/[12]{2}$/, '!')), ['pierwszy!', 'drugi!']);
  });

  const removeAccount = (cookie: string) => call(cookie, 'DELETE', '/auth/account');

  test('usunięcie konta bez historii kasuje je w całości, a kapitan musi oddać opaskę', async () => {
    const { captain, others, path } = await teamWith(2);
    assert.equal(await code(removeAccount('')), '401 NOT_LOGGED_IN');
    assert.equal(await code(removeAccount(captain.cookie)), '409 CAPTAIN_OF_TEAM');
    assert.equal((await removeAccount(others[0]!.cookie)).status, 204);
    assert.equal((await call<Session>(others[0]!.cookie, 'GET', '/session')).body.user, null);
    assert.equal((await call<Team>('', 'GET', path)).body.members.length, 1);
    assert.equal((await removeAccount(captain.cookie)).status, 204);
    assert.equal(await code(call('', 'GET', path)), '404 NOT_FOUND');
    assert.deepEqual(await rows(db, 'SELECT id FROM users'), []);
  });

  test('usunięcie konta przed startem zwalnia skład i zgłoszenie', async () => {
    const { owner, path } = await published();
    assert.equal(await code(removeAccount(owner.cookie)), '409 ORGANIZES_TOURNAMENT');
    const team = await squad('Wilki');
    await register(path, team);
    const roster = async () => (await call<Tournament>(owner.cookie, 'GET', path)).body.registrations.map((entry) => entry.players.length);
    const member = await user('Wilki-1');
    assert.equal((await removeAccount(member.cookie)).status, 204);
    assert.deepEqual(await roster(), [4]);
    await run(db, 'DELETE FROM team_members WHERE team_id = ? AND user_id <> ?', [team.teamId, team.id]);
    assert.equal((await removeAccount(team.cookie)).status, 204);
    assert.deepEqual(await roster(), []);
    assert.deepEqual(await rows(db, 'SELECT id FROM teams'), []);
    assert.equal((await call(owner.cookie, 'DELETE', path)).status, 204);
    await call(owner.cookie, 'POST', '/tournaments', settings());
    assert.equal((await removeAccount(owner.cookie)).status, 204);
    assert.deepEqual(await rows(db, 'SELECT id FROM tournaments'), []);
  });

  test('usunięcie konta po meczach zostawia wyniki, ale żadnych danych gracza', async () => {
    const { owner, path } = await published(bracket(4));
    const teams: Squad[] = [];
    for (const name of ['Alfa', 'Beta', 'Gama', 'Delta']) {
      const team = await squad(name);
      const id = idOf((await register(path, team)).body, team);
      await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
      teams.push(team);
    }
    const started = (await call<Tournament>(owner.cookie, 'POST', `${path}/start`)).body;
    const match = started.play[0]!.matches[0]!;
    const squadOf = (id: number | null) =>
      teams.find((team) => team.teamId === started.registrations.find((entry) => entry.id === id)!.team.id)!;
    const [reporter, rival] = [squadOf(match.teamA), squadOf(match.teamB)];
    const at = `${path}/stages/1/matches/${match.key}`;
    const maps = { maps: [{ map: 'Nuke', a: 13, b: 5 }] };
    assert.ok((await call(reporter.cookie, 'POST', `${at}/reports`, maps)).status < 300);
    const seen = (await call<Tournament>(rival.cookie, 'GET', path)).body.play[0]!.matches[0]!;
    assert.ok((await call(rival.cookie, 'POST', `${at}/dispute`, { reportId: seen.report!.id, note: 'Dzwoń: 500 600 700' })).status < 300);
    await call(owner.cookie, 'PUT', `${at}/result`, maps);
    const before = (await call<Tournament>('', 'GET', path)).body;

    const [{ steamId }] = await rows<{ steamId: string }>(db, 'SELECT steam_id AS steamId FROM users WHERE id = ?', [rival.id]) as [{ steamId: string }];
    const [{ inviteToken }] = await rows<{ inviteToken: string }>(db, 'SELECT invite_token AS inviteToken FROM teams WHERE id = ?', [rival.teamId]) as [{ inviteToken: string }];
    await run(db, 'DELETE FROM team_members WHERE team_id = ? AND user_id <> ?', [rival.teamId, rival.id]);
    assert.equal((await removeAccount(rival.cookie)).status, 204);

    const { name: rivalName } = (await call<Team>('', 'GET', `/teams/${rival.teamId}`)).body;
    const after = (await call<Tournament>('', 'GET', path)).body;
    assert.deepEqual(after.play, before.play);
    const { players } = after.registrations.find((entry) => entry.id === match.teamB)!;
    assert.deepEqual([players.length, players.find((player) => player.id === rival.id)!.nick], [5, 'Usunięty gracz']);
    // Cała baza, żeby nowa tabela z danymi gracza też tu wpadła.
    const tables = await rows<{ name: string }>(db, 'SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()');
    const dump = JSON.stringify(await Promise.all(tables.map(({ name }) => rows(db, `SELECT * FROM ${name}`))));
    for (const trace of [steamId, `${rivalName}-kapitan`, '500 600 700']) {
      assert.ok(!dump.includes(trace), trace);
    }
    assert.equal(await code(call('', 'GET', `/invites/${inviteToken}`)), '404 INVITE_NOT_FOUND');
    assert.equal((await call(owner.cookie, 'GET', `${path}/history`)).status, 200);
  });

  test('check-in: kapitan w swoim oknie, organizator zawsze, zmiana terminu go kasuje', async () => {
    const { owner, path } = await published(bracket(4));
    const team = await squad('Alfa');
    const rival = await squad('Beta');
    const id = idOf((await register(path, team)).body, team);
    const checkIn = (cookie: string, checkedIn: unknown = true) =>
      call<Tournament>(cookie, 'PUT', `${path}/registrations/${id}/check-in`, { checkedIn });
    assert.equal(await code(checkIn(owner.cookie) as never), '409 NOT_ACCEPTED');
    await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
    assert.equal(await code(checkIn(team.cookie) as never), '409 CHECK_IN_CLOSED');
    assert.equal(await code(checkIn(rival.cookie) as never), '403 NOT_CAPTAIN');
    assert.equal((await checkIn(owner.cookie)).body.registrations[0]!.checkedIn, true);
    const startsAt = inDays(1 / 48);
    const soon = { ...bracket(4), registrationEndsAt: startsAt, startsAt };
    const moved = (await call<Tournament>(owner.cookie, 'PUT', path, soon)).body;
    assert.deepEqual([moved.checkInOpen, moved.registrations[0]!.checkedIn], [true, false]);
    assert.equal((await checkIn(team.cookie, 'tak')).status, 400);
    assert.equal((await checkIn(team.cookie)).body.registrations[0]!.checkedIn, true);
    await call(owner.cookie, 'PUT', path, { ...soon, rules: 'Nowe' });
    assert.equal((await call<Tournament>('', 'GET', path)).body.registrations[0]!.checkedIn, true);
    assert.equal((await checkIn(team.cookie, false)).body.registrations[0]!.checkedIn, false);
  });

  test('gotowość: po vecie, a obie drużyny razem uruchamiają mecz', async () => {
    const { act, own, match, captains } = await running(4, { ...bracket(4), mapPool: ACTIVE_DUTY });
    const { a, b } = await captains('r1m1');
    const at = '/stages/1/matches/r1m1';
    const ready = (cookie: string, value = true) => act(cookie, 'PUT', `${at}/ready`, { ready: value });
    assert.equal(await code(ready(a)), '409 VETO_PENDING');
    for (const [step, move] of [...ACTIVE_DUTY.slice(0, 6), 'CT'].entries()) await own('POST', `${at}/veto`, { step, move });
    assert.equal(await code(ready((await captains('r1m2')).a)), '403 NOT_CAPTAIN');
    assert.equal((await ready(a)).status, 200);
    await ready(a, false);
    await ready(b);
    assert.deepEqual([(await match('r1m1')).room.readyA, (await match('r1m1')).room.readyB, (await match('r1m1')).status], [false, true, 'ready']);
    // Cofnięcie veta kasuje gotowość.
    await own('POST', `${at}/veto/undo`, { step: 7, keep: 6 });
    assert.equal((await match('r1m1')).room.readyB, false);
    await own('POST', `${at}/veto`, { step: 6, move: 'T' });
    assert.deepEqual((await Promise.all([ready(a), ready(b)])).map((entry) => entry.status), [200, 200]);
    assert.equal((await match('r1m1')).status, 'live');
    assert.equal(await code(ready(a, false)), '409 INVALID_STATE');
    assert.equal((await act(a, 'POST', `${at}/reports`, { maps: [{ map: ACTIVE_DUTY[6], a: 13, b: 7 }] })).status, 201);
    await own('POST', `${at}/reset`);
    const reset = await match('r1m1');
    assert.deepEqual([reset.status, reset.room.readyA, reset.veto!.next], ['ready', false, null]);
  });

  test('dane serwera widzą tylko gracze meczu i sędziowie, a po meczu nikt', async () => {
    const { act, own, squads, match } = await running(4, bracket(4));
    const at = '/stages/1/matches/r1m1';
    const { teamA } = await match('r1m1');
    const { teamA: otherTeam } = await match('r1m2');
    const nameOf = (id: number | null) => squads.get(id!)!;
    const judge = await user('sedzia');
    await own('PUT', `/judges/${judge.id}`);
    const room = { address: '203.0.113.7:27015', password: 'tajne-123', streamUrl: 'https://twitch.tv/x' };
    assert.equal(await code(act(nameOf(teamA).cookie, 'PUT', `${at}/room`, room)), '403 NOT_JUDGE');
    for (const bad of [{ address: 'x; quit' }, { password: 'a"b' }, { password: 'a;b' }, { password: 'a b' }, { address: '' },
      { streamUrl: 'javascript:alert(1)' }, { streamUrl: 'http://x.pl' }, { streamUrl: `https://x.pl/${'a'.repeat(200)}` }]) {
      assert.equal((await act(judge.cookie, 'PUT', `${at}/room`, { ...room, ...bad })).status, 400, JSON.stringify(bad));
    }
    assert.equal(await code(act(judge.cookie, 'PUT', '/stages/1/matches/r2m1/room', room)), '409 INVALID_STATE');
    assert.equal((await act(judge.cookie, 'PUT', `${at}/room`, room)).status, 200);

    const [player] = await rows<{ nick: string }>(db, 'SELECT nick FROM users WHERE id = ?', [nameOf(teamA).ids[3]!]);
    const seenBy = async (cookie: string) => {
      const { body } = await act(cookie, 'GET', '');
      const view = body.play[0]!.matches[0]!.room;
      if (!view.server) assert.ok(!JSON.stringify(body).includes('tajne-123'));
      return [view.server?.password ?? null, view.streamUrl];
    };
    for (const cookie of [judge.cookie, nameOf(teamA).cookie, (await user(player!.nick)).cookie]) {
      assert.deepEqual(await seenBy(cookie), ['tajne-123', room.streamUrl]);
    }
    for (const cookie of ['', nameOf(otherTeam).cookie]) assert.deepEqual(await seenBy(cookie), [null, room.streamUrl]);
    await own('PUT', `${at}/result`, maps('A'));
    for (const cookie of [judge.cookie, nameOf(teamA).cookie]) assert.deepEqual(await seenBy(cookie), [null, room.streamUrl]);

    // Nowa drużyna w finale nie dostaje danych ustawionych dla poprzedniej.
    await own('PUT', '/stages/1/matches/r1m2/result', maps('A'));
    await own('PUT', '/stages/1/matches/r2m1/room', room);
    await own('PUT', `${at}/result`, maps('B'));
    assert.equal((await match('r2m1')).room.server, null);
  });

  test('termin: kapitan proponuje, rywal przyjmuje albo podaje inny', async () => {
    const { act, own, match, captains } = await running(4, bracket(4));
    const { a, b } = await captains('r1m1');
    const other = (await captains('r1m2')).a;
    const at = '/stages/1/matches/r1m1/proposal';
    const [first, second] = [inDays(1), inDays(3)];
    const propose = (cookie: string, scheduledAt: unknown) => act(cookie, 'PUT', at, { scheduledAt });
    const accept = (cookie: string, scheduledAt: string) => act(cookie, 'POST', `${at}/accept`, { scheduledAt });
    const seenBy = async (cookie: string) => (await act(cookie, 'GET', '')).body.play[0]!.matches[0]!;

    assert.equal(await code(propose(other, first)), '403 NOT_CAPTAIN');
    assert.equal(await code(propose(a, 'jutro')), '400 INVALID_INPUT');
    assert.equal(await code(propose(a, inDays(-1))), '409 DATE_PASSED');
    assert.equal(await code(accept(b, first)), '409 PROPOSAL_OUTDATED');
    assert.equal((await propose(a, first)).status, 200);
    for (const cookie of [a, b]) assert.deepEqual([(await seenBy(cookie)).canPropose, (await seenBy(cookie)).proposal], [true, { side: 'A', scheduledAt: first }]);
    assert.deepEqual([(await match('r1m1')).canPropose, (await match('r1m1')).proposal?.side], [false, 'A']);
    for (const cookie of ['', other]) assert.deepEqual([(await seenBy(cookie)).canPropose, (await seenBy(cookie)).proposal], [false, null]);
    assert.equal(await code(accept(a, first)), '403 OWN_PROPOSAL');
    assert.equal(await code(act(b, 'DELETE', at)), '409 PROPOSAL_OUTDATED');

    // Rywal podaje inny termin, więc poprzedniego nie da się już przyjąć.
    await propose(b, second);
    assert.equal(await code(accept(b, first)), '409 PROPOSAL_OUTDATED');
    assert.equal(await code(accept(a, first)), '409 PROPOSAL_OUTDATED');
    assert.equal((await accept(a, second)).status, 200);
    assert.deepEqual([(await match('r1m1')).scheduledAt, (await match('r1m1')).proposal], [second, null]);
    const [entry] = (await own('GET', '/history')).body as unknown as { action: string; details: object }[];
    assert.equal(entry!.action, 'date_agreed');
    assert.equal((entry!.details as { scheduledAt: string }).scheduledAt, second);

    // Wycofanie, minięty termin, decyzja organizatora i start meczu kończą rozmowę.
    await propose(a, first);
    assert.equal((await act(a, 'DELETE', at)).body.play[0]!.matches[0]!.proposal, null);
    await propose(a, first);
    await run(db, "UPDATE match_rooms SET proposal_at = '2020-01-01 10:00:00'");
    assert.equal(await code(accept(b, '2020-01-01T10:00:00.000Z')), '409 DATE_PASSED');
    await own('PUT', '/stages/1/matches/r1m1/schedule', { scheduledAt: first });
    assert.deepEqual([(await match('r1m1')).scheduledAt, (await match('r1m1')).proposal], [first, null]);
    await propose(a, second);
    await own('PUT', '/stages/1/matches/r1m1/result', maps('A'));
    assert.equal(await code(propose(a, second)), '409 INVALID_STATE');
    await own('POST', '/stages/1/matches/r1m1/reset');
    assert.equal((await match('r1m1')).proposal, null);
  });

  test('termin: organizator może nie pozwolić kapitanom się umawiać', async () => {
    const { act, captains } = await running(4, { ...bracket(4), captainDates: false });
    const { a } = await captains('r1m1');
    assert.equal(await code(act(a, 'PUT', '/stages/1/matches/r1m1/proposal', { scheduledAt: inDays(1) })), '403 DATES_BY_ORGANIZER');
    assert.equal((await act(a, 'GET', '')).body.play[0]!.matches[0]!.canPropose, false);
  });

  test('termin całej kolejki: tylko organizator i tylko mecze przed startem', async () => {
    const { act, own, match, captains, state } = await running(8, bracket(8));
    const judge = await user('sedzia');
    await own('PUT', `/judges/${judge.id}`);
    const time = inDays(1);
    const set = (matches: unknown, scheduledAt: unknown = time, stage = 1) => own('PUT', `/stages/${stage}/schedule`, { matches, scheduledAt });
    const { a } = await captains('r1m1');
    await act(a, 'PUT', '/stages/1/matches/r1m1/proposal', { scheduledAt: inDays(2) });
    assert.equal(await code(act(judge.cookie, 'PUT', '/stages/1/schedule', { matches: ['r1m1'], scheduledAt: time })), '403 NOT_MANAGER');
    for (const matches of [[], 'r1m1', undefined]) assert.equal(await code(set(matches)), '400 INVALID_INPUT');
    assert.equal(await code(set(['r1m1'], null)), '400 INVALID_INPUT');
    assert.equal(await code(set(['r1m1', 'r9m9'])), '404 NOT_FOUND');
    assert.equal(await code(set(['r1m1'], time, 2)), '404 NOT_FOUND');
    // Także mecze, w których drużyny nie są jeszcze znane.
    assert.equal((await set(['r1m1', 'r1m2', 'r2m1'])).status, 200);
    assert.deepEqual((await state()).play[0]!.matches.filter((entry) => entry.scheduledAt === time).map(({ key }) => key), ['r1m1', 'r1m2', 'r2m1']);
    assert.equal((await match('r1m1')).proposal, null);

    await own('PUT', '/stages/1/matches/r1m3/result', maps('A'));
    assert.equal(await code(set(['r1m3', 'r1m4'])), '409 INVALID_STATE');
    assert.equal((await match('r1m4')).scheduledAt, null);
  });

  test('wezwanie sędziego: jedno naraz, ukryte przed innymi, znika z kontem', async () => {
    const { act, own, match, captains } = await running(4, bracket(4));
    const { a, b } = await captains('r1m1');
    const other = (await captains('r1m2')).a;
    const at = '/stages/1/matches/r1m1/call';
    assert.equal(await code(act(other, 'POST', at, { note: 'x' })), '403 NOT_CAPTAIN');
    assert.equal((await act(a, 'POST', at, { note: '' })).status, 400);
    assert.equal((await act(a, 'POST', at, { note: 'Dzwoń: 500 600 700' })).status, 201);
    assert.equal(await code(act(b, 'POST', at, { note: 'My też' })), '409 ALREADY_CALLED');
    assert.deepEqual((await match('r1m1')).room.call, { side: 'A', note: 'Dzwoń: 500 600 700' });
    for (const cookie of ['', other]) assert.equal((await act(cookie, 'GET', '')).body.play[0]!.matches[0]!.room.call, null);
    assert.equal(await code(act(b, 'DELETE', at)), '403 NOT_YOUR_CALL');
    assert.equal((await act(a, 'DELETE', at)).status, 200);
    assert.equal((await act(b, 'POST', at, { note: 'Brak serwera' })).status, 201);
    assert.equal((await own('DELETE', at)).status, 200);
    assert.equal((await match('r1m1')).room.call, null);

    // Treść to dane gracza: znika z kontem i nie trafia do historii.
    await act(a, 'POST', at, { note: 'Dzwoń: 500 600 700' });
    const [{ id }] = await rows<{ id: number }>(db, 'SELECT call_by AS id FROM match_rooms') as [{ id: number }];
    await run(db, 'DELETE FROM team_members WHERE user_id <> ?', [id]);
    assert.equal((await removeAccount(a)).status, 204);
    assert.equal((await match('r1m1')).room.call, null);
    for (const table of ['match_rooms', 'audit_log']) {
      assert.ok(!JSON.stringify(await rows(db, `SELECT * FROM ${table}`)).includes('500 600'), table);
    }
    await act(b, 'POST', at, { note: 'Rywal zniknął' });
    await own('PUT', '/stages/1/matches/r1m1/result', { walkover: 'B' });
    await own('POST', '/stages/1/matches/r1m1/reset');
    assert.equal((await match('r1m1')).room.call, null);
  });

  test('strona turnieju: opis, nagrody i koniec, zawsze od organizatora', async () => {
    const { act, own, captains, state } = await running(4, bracket(4));
    const { a } = await captains('r1m1');
    const details = { description: 'Finał na żywo: https://example.com', prizes: [{ name: '1. miejsce', prize: '500 zł' }], endsAt: inDays(5) };
    const start = await state();
    assert.deepEqual([start.description, start.prizes, start.endsAt, start.finishedAt, start.imageUrl], ['', [], null, null, null]);
    assert.equal(await code(act(a, 'PUT', '/details', details)), '403 NOT_MANAGER');
    const bad: [string, object][] = [
      ['długi opis', { description: 'x'.repeat(5001) }],
      ['bez opisu', { description: undefined }],
      ['nagrody nie są listą', { prizes: 'dużo' }],
      ['za dużo nagród', { prizes: Array(11).fill(details.prizes[0]) }],
      ['pusta nagroda', { prizes: [{ name: '1. miejsce', prize: ' ' }] }],
      ['nagroda bez pól', { prizes: [null] }],
      ['koniec przed startem', { endsAt: inDays(1) }],
      ['zła data', { endsAt: 'za tydzień' }],
      ['brak daty', { endsAt: undefined }],
    ];
    for (const [name, change] of bad) {
      assert.equal(await code(own('PUT', '/details', { ...details, ...change })), '400 INVALID_INPUT', name);
    }
    assert.equal((await own('PUT', '/details', details)).status, 200);
    for (const [key, value] of Object.entries(details)) {
      assert.deepEqual((await act('', 'GET', '')).body[key as keyof typeof details], value, key);
    }
    const cleared = (await own('PUT', '/details', { description: '', prizes: [], endsAt: null })).body;
    assert.deepEqual([cleared.description, cleared.prizes, cleared.endsAt], ['', [], null]);
  });

  test('strona turnieju: start nie wypadnie po planowanym końcu', async () => {
    const { owner, path } = await published();
    const put = (suffix: string, body: object) => call(owner.cookie, 'PUT', path + suffix, body);
    // Raz policzone, bo druga data mogłaby już wypaść w następnej sekundzie.
    const end = inDays(3);
    await put('/details', { description: '', prizes: [], endsAt: end });
    assert.equal(await code(put('', settings({ startsAt: inDays(4) }))), '400 INVALID_INPUT');
    assert.equal((await put('', settings({ startsAt: end }))).status, 200);
  });

  test('obrazek turnieju: sprawdzony, w podglądzie linku, a w szkicu niewidoczny', async () => {
    const owner = await organizer();
    const stranger = await organizer('obcy');
    const { slug } = (await call<Tournament>(owner.cookie, 'POST', '/tournaments', settings())).body;
    const path = `/tournaments/${slug}`;
    const upload = (cookie: string, data: Buffer) =>
      call<Tournament & { error: { code: string } }>(cookie, 'PUT', `${path}/image`, data, { 'content-type': 'image/png' });
    assert.equal(await code(upload(owner.cookie, Buffer.from('<svg onload="x">'))), '400 INVALID_IMAGE');
    assert.equal(await code(upload(owner.cookie, Buffer.concat([PNG, Buffer.alloc(1024 * 1024)]))), '413 TOO_LARGE');
    const { imageUrl } = (await upload(owner.cookie, PNG)).body;
    assert.match(imageUrl!, new RegExp(`^/api/tournaments/${slug}/image\\?v=[0-9a-f]{12}$`));

    const get = (cookie = '') => fetch(base + imageUrl, { headers: { cookie } });
    assert.equal((await get()).status, 404);
    const draft = await get(owner.cookie);
    assert.match(draft.headers.get('cache-control')!, /^private/);
    assert.deepEqual(Buffer.from(await draft.arrayBuffer()), PNG);

    await call(owner.cookie, 'POST', `${path}/publish`);
    const image = await get();
    assert.deepEqual([image.status, image.headers.get('content-type'), image.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
    assert.equal(await code(upload(stranger.cookie, PNG)), '403 NOT_MANAGER');
    assert.equal(await code(call(stranger.cookie, 'DELETE', `${path}/image`)), '403 NOT_MANAGER');
    const [shown] = (await call<TournamentSummary[]>('', 'GET', '/tournaments')).body;
    assert.equal(shown!.imageUrl, imageUrl);
    assert.ok(withPreview('<title>x</title>', shown!, ORIGIN).includes(`og:image" content="${ORIGIN}${imageUrl}"`));
    assert.equal((await call<Tournament>(owner.cookie, 'DELETE', `${path}/image`)).body.imageUrl, null);
    assert.equal((await get()).status, 404);
    assert.ok(!withPreview('<title>x</title>', { ...shown!, imageUrl: null }, ORIGIN).includes('og:image'));
  });

  test('archiwum: zakończone od ostatniego, ze zwycięzcą, stronami i wyszukiwaniem', async () => {
    const { owner, path, own, state } = await running(4, bracket(4));
    const archive = async (query = '') => (await call<Archive>('', 'GET', `/archive${query}`)).body;
    assert.deepEqual(await archive(), { tournaments: [], more: false });
    for (const key of ['r1m1', 'r1m2', 'r2m1']) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    const { finishedAt, play } = await state();
    assert.ok(Math.abs(Date.parse(finishedAt!) - Date.now()) < 60_000);
    const { tournaments: [first] } = await archive();
    const winner = (await state()).registrations.find((entry) => entry.id === play[0]!.matches.at(-1)!.winner)!.team;
    assert.deepEqual([first!.finishedAt, first!.winner], [finishedAt, winner]);

    // Korekta po końcu zostawia datę, a powrót do gry ją kasuje.
    await run(db, "UPDATE tournaments SET finished_at = '2026-01-02 10:00:00'");
    await own('PUT', '/stages/1/matches/r2m1/result', maps('B'));
    assert.equal((await state()).finishedAt, '2026-01-02T10:00:00.000Z');
    assert.notEqual((await archive()).tournaments[0]!.winner!.id, winner.id);
    await own('POST', '/stages/1/matches/r2m1/reset');
    assert.equal((await state()).finishedAt, null);
    assert.deepEqual((await archive()).tournaments, []);
    await own('PUT', '/stages/1/matches/r2m1/result', maps('A'));

    // Trzydzieści dawnych turniejów: druga strona i tylko trzy na stronie głównej.
    const { id } = (await rows<{ id: number }>(db, 'SELECT id FROM tournaments'))[0]!;
    for (let i = 1; i <= 30; i++) {
      await run(db, `INSERT INTO tournaments (owner_id, slug, name, rules, status, max_teams, registration_ends_at, starts_at, finished_at)
        SELECT owner_id, ?, ?, '', 'finished', 4, starts_at, starts_at, ? FROM tournaments WHERE id = ?`,
      [`dawny-${i}`, `Dawny 100% nr ${i}`, new Date(Date.UTC(2025, 0, i)), id]);
    }
    const [one, two] = [await archive(), await archive('?page=2')];
    assert.deepEqual([one.tournaments.length, one.more, two.tournaments.length, two.more], [24, true, 7, false]);
    assert.deepEqual([one.tournaments[0]!.slug, one.tournaments[1]!.slug, two.tournaments.at(-1)!.slug], [path.split('/').at(-1), 'dawny-30', 'dawny-1']);
    assert.equal(one.tournaments[1]!.winner, null);
    assert.equal((await call<TournamentSummary[]>(owner.cookie, 'GET', '/tournaments')).body.length, 3);
    assert.deepEqual((await archive('?q=nr%2017')).tournaments.map(({ slug }) => slug), ['dawny-17']);
    assert.equal((await archive('?q=100%25%20nr%203')).tournaments.length, 2);
    assert.equal((await archive('?q=_')).tournaments.length, 0);
    for (const page of ['0', '-1', 'x', '1.5']) assert.equal(await code(call('', 'GET', `/archive?page=${page}`)), '400 INVALID_INPUT');
  });

  test('archiwum: zwycięzca jednej grupy i jego brak przy kilku', async () => {
    const winnerWith = async (groups: number, count: number) => {
      const { own, state } = await running(count, settings({ maxTeams: count, stages: [{ format: 'groups', bestOf: 1, groups, advance: 1 }] }));
      for (const { key } of (await state()).play[0]!.matches) await own('PUT', `/stages/1/matches/${key}/result`, { walkover: 'A' });
      const { status, slug, play, registrations } = await state();
      assert.equal(status, 'finished');
      const { tournaments } = (await call<Archive>('', 'GET', '/archive')).body;
      return { shown: tournaments.find((entry) => entry.slug === slug)!.winner?.id, first: registrations.find((entry) => entry.id === play[0]!.standings[0]!.team)!.team.id };
    };
    const single = await winnerWith(1, 4);
    assert.equal(single.shown, single.first);
    await run(db, 'DELETE FROM tournaments');
    await run(db, 'DELETE FROM teams');
    assert.equal((await winnerWith(2, 8)).shown, undefined);
  });

  test('BO5 tylko w finale, a transmisję turnieju ustawia organizator także w trakcie', async () => {
    const owner = await organizer('bo5');
    const stage = { format: 'single_elimination' as const, bestOf: 1 as const, finalBestOf: 5 as const, thirdPlace: false };
    const bad = settings({ maxTeams: 4, stages: [{ ...stage, bestOf: 5 }] });
    assert.equal((await call(owner.cookie, 'POST', '/tournaments', bad)).status, 400);
    const { act, own, match, captains } = await running(4, settings({ maxTeams: 4, stages: [stage] }));
    for (const key of ['r1m1', 'r1m2']) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    assert.equal((await match('r2m1')).bestOf, 5);
    const names = ACTIVE_DUTY.slice(0, 5);
    const series = (winners: string) => ({
      maps: [...winners].map((side, index) => ({ map: names[index], a: side === 'A' ? 13 : 4, b: side === 'A' ? 4 : 13 })),
    });
    for (const wrong of ['AA', 'AABB', 'AAAB', 'AAAAA']) {
      assert.equal((await own('PUT', '/stages/1/matches/r2m1/result', series(wrong))).status, 400, wrong);
    }
    assert.equal((await own('PUT', '/stages/1/matches/r2m1/result', series('ABABA'))).body.status, 'finished');

    const { a } = await captains('r1m1');
    assert.equal(await code(act(a, 'PUT', '/stream', { streamUrl: 'https://twitch.tv/x' })), '403 NOT_MANAGER');
    assert.equal((await own('PUT', '/stream', { streamUrl: 'https://twitch.tv/x' })).body.streamUrl, 'https://twitch.tv/x');
    assert.equal((await own('PUT', '/stream', { streamUrl: '' })).body.streamUrl, null);
  });

  const steamIdOf = async (id: number) =>
    (await rows<{ steamId: string }>(db, 'SELECT steam_id AS steamId FROM users WHERE id = ?', [id]))[0]!.steamId;
  /** Administrator nadany tak jak na serwerze: poleceniem. */
  async function administrator() {
    const account = await user('admin');
    execFileSync(process.execPath, ['src/server/grant.ts', 'admin', await steamIdOf(account.id)],
      { env: { ...process.env, DATABASE_URL: url! }, stdio: 'pipe' });
    return account;
  }

  /** Turniej z vetem, serwerem i dokończonym vetem w pierwszym półfinale. */
  async function withServer(bestOf: 1 | 3 = 1) {
    const game = await fakeCs2('rcon-tajne');
    servers.push(game);
    const settingsOf = bracket(4);
    const stages = settingsOf.stages.map((stage) => ({ ...stage, bestOf }));
    const setup = await running(4, { ...settingsOf, stages, mapPool: ACTIVE_DUTY });
    const { own, match } = setup;
    const at = '/stages/1/matches/r1m1';
    const added = await own('POST', '/servers', { name: 'Serwer 1', address: game.address, rconPassword: 'rcon-tajne' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    for (let { veto } = await match('r1m1'); veto!.next; { veto } = await match('r1m1')) {
      const move = veto!.next.type === 'side' ? 'CT' : veto!.available[0];
      assert.equal((await own('POST', `${at}/veto`, { step: veto!.steps.length, move })).status, 200);
    }
    const serverId = added.body.servers[0]!.id;
    const site = { url: '', header: '', token: '', config: {} as Record<string, any> };
    game.hooks.load = async (address, header, token) => {
      // Serwer zna publiczny adres strony; w teście ten sam adres jest na innym porcie.
      Object.assign(site, { url: address.replace(ORIGIN, base), header, token });
      const response = await fetch(site.url, { headers: { [header]: token } });
      if (!response.ok) return null;
      site.config = await response.json() as Record<string, any>;
      return site.config.matchid as number;
    };
    const event = async (body: object, token = site.token) => (await fetch(`${site.url}/events`, {
      method: 'POST', headers: { 'content-type': 'application/json', [site.header]: token }, body: JSON.stringify(body),
    })).status;
    const score = (a: number, b: number, map_number = 0, name = 'round_end') =>
      event({ event: name, map_number, team1: { score: a }, team2: { score: b } });
    const command = (action: string, body: object = {}) => own('POST', `${at}/server/command`, { action, ...body });
    return { ...setup, game, at, serverId, site, event, score, command, load: () => own('POST', `${at}/server`, { serverId }) };
  }

  test('serwer CS2: sprawdza hasło przy dodaniu i nie pokazuje go nikomu', async () => {
    const { own, act, captains, game, serverId, at } = await withServer();
    const { a } = await captains('r1m1');
    const add = (changes: object, cookie?: string) => {
      const body = { name: 'Drugi', address: game.address, rconPassword: 'rcon-tajne', ...changes };
      return code(cookie ? act(cookie, 'POST', '/servers', body) : own('POST', '/servers', body));
    };
    assert.equal(await add({ rconPassword: 'zle' }), '400 WRONG_RCON_PASSWORD');
    assert.equal(await add({ address: '127.0.0.1:1' }), '502 SERVER_UNREACHABLE');
    for (const bad of [{ address: 'a b' }, { address: 'x:99999' }, { address: 'http://x' }, { rconPassword: '' }, { rconPassword: 'a b' }, { name: '' }]) {
      assert.equal(await add(bad), '400 INVALID_INPUT', JSON.stringify(bad));
    }
    assert.equal(await add({}, a), '403 NOT_MANAGER');
    game.state.plugin = false;
    assert.equal(await add({}), '409 NO_MATCHZY');
    game.state.plugin = true;

    const judge = await user('sedzia');
    await own('PUT', `/judges/${judge.id}`);
    for (const cookie of ['', a, judge.cookie]) {
      const { body } = await act(cookie, 'GET', '');
      assert.equal(body.servers.length, cookie === judge.cookie ? 1 : 0);
      assert.ok(!JSON.stringify(body).includes('rcon-tajne'));
    }
    assert.equal(await code(act(a, 'POST', `${at}/server`, { serverId })), '403 NOT_JUDGE');
    assert.equal(await code(act(a, 'POST', `${at}/server/command`, { action: 'pause' })), '403 NOT_JUDGE');
    assert.equal(await code(act(judge.cookie, 'DELETE', `/servers/${serverId}`)), '403 NOT_MANAGER');
    assert.equal((await own('DELETE', `/servers/${serverId}`)).body.servers.length, 0);

    // Poza własnym komputerem strona nie łączy się z siecią prywatną.
    await assert.rejects(withRcon({ address: game.address, password: 'x', allowPrivate: false }, async () => {}), { code: 'PRIVATE_ADDRESS' });
  });

  test('serwer CS2: mecz od wczytania, przez cofniętą rundę, do wyniku', async () => {
    const { act, match, captains, squads, game, site, event, score, command, load } = await withServer(3);
    assert.equal(await code(command('pause')), '409 NO_SERVER');
    assert.equal((await load()).status, 200);
    const loaded = await match('r1m1');
    const { teamA } = loaded;
    assert.equal(loaded.game!.phase, 'loaded');
    assert.equal(loaded.room.server!.address, game.address);
    assert.ok(game.commands.includes(`sv_password "${loaded.room.server!.password}"`));
    const maps = loaded.veto!.maps;
    assert.equal(site.config.num_maps, 3);
    assert.deepEqual(site.config.maplist.map((name: string) => name.slice(3)), maps.map(({ map }) => map.toLowerCase().replace('dust ii', 'dust2')));
    assert.deepEqual(site.config.map_sides, maps.map(({ startsCt }) => startsCt ? `team${startsCt === 'A' ? 1 : 2}_ct` : 'knife'));
    const steamIds = await rows<{ steamId: string }>(db, `SELECT steam_id AS steamId FROM users WHERE id IN (${squads.get(teamA!)!.ids.join()})`);
    assert.deepEqual(site.config.team1.players.toSorted(), steamIds.map((entry) => entry.steamId).toSorted());
    assert.equal(site.config.spectators.players.length, 1);
    assert.equal(await code(load()), '409 SERVER_BUSY');

    // Bez właściwego tokenu nikt nie odczyta składów ani nie wpisze wyniku.
    assert.equal((await fetch(site.url)).status, 401);
    assert.equal(await event({ event: 'going_live' }, 'x'), 401);

    assert.equal((await command('start')).status, 200);
    assert.equal(await event({ event: 'player_death' }), 204);
    assert.equal(await event({ event: 'going_live' }), 204);
    assert.equal((await match('r1m1')).status, 'live');
    await score(1, 0);
    await score(2, 0);
    await score(2, 1);
    assert.equal((await command('restore', { round: 2 })).body.play[0]!.matches[0]!.game!.paused, true);
    assert.deepEqual((await match('r1m1')).game!.maps, [{ map: maps[0]!.map, a: 2, b: 0 }]);
    const { a } = await captains('r1m1');
    const seen = (await act(a, 'GET', '')).body.play[0]!.matches[0]!.game!;
    assert.deepEqual([seen.maps.length, seen.restorable], [1, []]);
    assert.equal((await command('unpause')).status, 200);
    await command('say', { text: 'Gramy; quit' });
    assert.equal(game.commands.at(-1), 'css_asay Gramy quit');
    for (const bad of [{ action: 'quit' }, { action: 'restore', round: '1; quit' }, { action: 'say', text: ';' }]) {
      assert.equal((await command(bad.action, bad)).status, 400, JSON.stringify(bad));
    }
    game.state.stuck = true;
    const refused = await command('restore', { round: 1 });
    assert.equal(refused.status, 409);
    assert.match(refused.body.error.message, /halftime/);
    game.state.stuck = false;

    await score(13, 4, 0, 'map_result');
    assert.equal((await match('r1m1')).status, 'live');
    assert.equal((await match('r1m1')).game!.phase, 'loaded');
    assert.equal((await command('start')).status, 200);
    assert.equal(game.commands.at(-1), 'mp_warmup_end');
    await event({ event: 'going_live' });
    assert.equal((await match('r1m1')).game!.phase, 'live');
    await score(16, 14, 1, 'map_result');
    await event({ event: 'series_end' });
    const done = await match('r1m1');
    assert.deepEqual([done.status, done.winner, done.game, done.room.server], ['finished', teamA, null, null]);
    assert.deepEqual(done.result, { kind: 'played', maps: [{ map: maps[0]!.map, a: 13, b: 4 }, { map: maps[1]!.map, a: 16, b: 14 }] });
    const history = (await act((await captains('r1m1')).a, 'GET', '/history'));
    assert.equal(history.status, 403);
  });

  test('serwer CS2: reset, spór i przerwany mecz oddają decyzję człowiekowi', async () => {
    const { own, act, match, captains, game, at, event, score, command, load, site } = await withServer();
    assert.equal((await load()).status, 200);
    await event({ event: 'going_live' });
    await score(13, 5);
    await own('POST', `${at}/reset`);
    // Stary token już nie działa, więc spóźniony wynik nie wróci.
    assert.equal(await score(13, 5, 0, 'map_result'), 401);
    assert.equal((await match('r1m1')).status, 'ready');

    // Porzucony mecz z tej strony kończy się sam, a cudzy zostaje.
    const { source } = game.state;
    game.state.source = 'https://inna.pl/mecz.json';
    assert.equal(await code(load()), '409 SERVER_BUSY');
    game.state.source = source;
    // Po serii serwer czyści się sam, z opóźnieniem. Nowy mecz musi na to poczekać.
    game.state.gamestate = 'post_game';
    assert.equal(await code(load()), '409 SERVER_FINISHING');
    assert.ok(!game.commands.includes('css_endmatch'));
    game.state.gamestate = 'warmup';
    assert.equal((await load()).status, 200);
    assert.ok(game.commands.includes('css_endmatch'));
    await score(9, 5);
    await event({ event: 'series_end' });
    assert.deepEqual([(await match('r1m1')).status, (await match('r1m1')).game!.phase], ['live', 'ended']);
    // Serwer zdążył się zrestartować: odpięcie działa, inne polecenia nie.
    Object.assign(game.state, { matchId: 0, gamestate: 'none' });
    assert.equal(await code(command('pause')), '409 OTHER_MATCH');
    assert.equal((await command('end')).body.play[0]!.matches[0]!.game, null);

    assert.equal((await load()).status, 200);
    const { a, b } = await captains('r1m1');
    const { map } = (await match('r1m1')).veto!.maps[0]!;
    await act(a, 'POST', `${at}/reports`, { maps: [{ map, a: 13, b: 0 }] });
    await act(b, 'POST', `${at}/dispute`, { reportId: (await match('r1m1')).report!.id, note: 'Nie tak było' });
    await score(5, 13, 0, 'map_result');
    assert.deepEqual([(await match('r1m1')).status, (await match('r1m1')).report!.disputed], ['live', true]);
    assert.equal((await own('PUT', `${at}/result`, { maps: [{ map, a: 5, b: 13 }] })).status, 200);
    assert.equal(await event({ event: 'series_end' }), 204);

    // Nieudane wczytanie nie zostawia śladu.
    await own('POST', `${at}/reset`);
    Object.assign(game.state, { matchId: 0, gamestate: 'none' });
    game.hooks.load = async () => null;
    assert.equal(await code(load()), '409 LOAD_FAILED');
    assert.equal((await match('r1m1')).game, null);
    assert.equal((await rows(db, 'SELECT id FROM server_matches')).length, 0);
    assert.ok(site.token.length >= 32);
  });

  test('serwer CS2: wynik z serwera ma w historii własny podpis', async () => {
    const { own, score, load } = await withServer();
    await load();
    await score(13, 5, 0, 'map_result');
    const [entry] = (await own('GET', '/history')).body as unknown as { actor: string; action: string }[];
    assert.deepEqual([entry!.actor, entry!.action], ['Serwer CS2', 'auto_result']);
  });

  test('statystyki: od rund na serwerze do rankingu turnieju i drużyny', async () => {
    const { own, act, match, squads, at, serverId, event, command, load } = await withServer();
    const { teamA, teamB } = await match('r1m1');
    const [a, b] = [squads.get(teamA!)!, squads.get(teamB!)!];
    const steam = new Map((await rows<{ id: number; steamId: string }>(db, 'SELECT id, steam_id AS steamId FROM users')).map((user) => [user.id, user.steamId]));
    const round = (scoreA: number, scoreB: number, kills: Record<number, number>, map_number = 0) => {
      const list = (ids: number[]) => ids.filter((id) => id in kills).map((id) => ({
        steamid: steam.get(id), name: 'x',
        stats: { kills: kills[id], deaths: 1, assists: 2, damage: kills[id]! * 90, headshot_kills: 1, '2k': 0, '3k': 0, '4k': 0, '5k': 0 },
      }));
      return event({ event: 'round_end', map_number, team1: { score: scoreA, players: list(a.ids) }, team2: { score: scoreB, players: list(b.ids) } });
    };
    type Lines = { id: number; nick: string; kills: number; rounds: number; side?: string; team?: number; maps: number }[];
    const read = async (path: string, cookie = '') => (await act(cookie, 'GET', path)).body as unknown as { players: Lines; maps: { map: string; players: Lines }[] };
    const [first, second] = [a.ids[0]!, b.ids[0]!];

    await load();
    await event({ event: 'going_live' });
    await round(1, 0, { [first]: 2, [second]: 0 });
    await round(2, 0, { [first]: 5, [second]: 0 });
    assert.equal((await match('r1m1')).hasStats, true);
    // W trakcie meczu widać go przy meczu, ale ranking czeka na oficjalny wynik.
    assert.equal((await read(`${at}/stats`)).maps[0]!.players.find((player) => player.id === first)!.kills, 5);
    assert.deepEqual((await read('/stats')).players, []);
    await command('restore', { round: 1 });
    assert.equal((await read(`${at}/stats`)).maps[0]!.players.find((player) => player.id === first)!.kills, 2);

    // Wynik wyprzedza ostatnią rundę, bo serwer wysyła je niezależnie.
    await round(12, 5, { [first]: 20, [second]: 9 });
    await event({ event: 'map_result', map_number: 0, team1: { score: 13, players: [] }, team2: { score: 5, players: [] } });
    assert.equal((await match('r1m1')).status, 'finished');
    assert.equal((await match('r1m1')).hasStats, false);
    assert.equal(await round(13, 5, { [first]: 21, [second]: 9 }), 204);
    const { players } = await read('/stats');
    assert.deepEqual(players.map(({ id, team, kills, rounds, maps }) => [id, team, kills, rounds, maps]).toSorted((x, y) => y[2]! - x[2]!),
      [[first, teamA, 21, 18, 1], [second, teamB, 9, 18, 1]]);
    assert.ok(players.every((player) => player.nick && !('steamId' in player)));

    const [{ teamId }] = await rows<{ teamId: number }>(db, 'SELECT team_id AS teamId FROM registrations WHERE id = ?', [teamB]) as [{ teamId: number }];
    const team = await (await fetch(`${base}/api/teams/${teamId}/stats`)).json() as { players: Lines; maps: object[] };
    assert.deepEqual(team.players.map(({ id, kills }) => [id, kills]), [[second, 9]]);
    const [{ map }] = (await match('r1m1')).veto!.maps as unknown as [{ map: string }];
    assert.deepEqual(team.maps, [{ map, won: 0, lost: 1 }]);

    // Usunięcie serwera nie zabiera statystyk, a wynik inny niż na serwerze już tak.
    await own('DELETE', `/servers/${serverId}`);
    assert.equal((await read('/stats')).players.length, 2);
    await own('PUT', `${at}/result`, { maps: [{ map, a: 13, b: 6 }] });
    assert.deepEqual([(await read('/stats')).players, (await match('r1m1')).hasStats], [[], false]);
    await own('PUT', `${at}/result`, { maps: [{ map, a: 13, b: 5 }] });
    assert.equal((await read('/stats')).players.length, 2);
    await own('POST', `${at}/reset`);
    assert.equal((await rows(db, 'SELECT map FROM map_stats')).length, 0);
    assert.equal(await code(act('', 'GET', '/stages/1/matches/x9/stats')), '404 NOT_FOUND');
  });

  test('administrator nadaje i odbiera rolę organizatora, nikt inny', async () => {
    const admin = await administrator();
    const gracz = await user('Jan_Kowalski');
    const owner = await organizer();
    const at = `/admin/accounts/${gracz.id}/organizer`;
    for (const cookie of [gracz.cookie, owner.cookie]) {
      assert.equal(await code(call(cookie, 'PUT', at, { value: true })), '403 NOT_ADMIN');
      assert.equal(await code(call(cookie, 'GET', '/admin/accounts')), '403 NOT_ADMIN');
      assert.equal(await code(call(cookie, 'PUT', `/admin/bans/${STEAM_ID}`, { reason: 'x' })), '403 NOT_ADMIN');
      assert.equal(await code(call(cookie, 'DELETE', `/admin/bans/${STEAM_ID}`)), '403 NOT_ADMIN');
    }
    assert.equal(await code(call('', 'GET', '/admin/accounts')), '401 NOT_LOGGED_IN');
    assert.equal((await call(admin.cookie, 'PUT', at, { value: true })).status, 204);
    const me = (await call<Session>(gracz.cookie, 'GET', '/session')).body.user!;
    assert.deepEqual([me.isOrganizer, me.isAdmin], [true, false]);
    assert.equal((await call(gracz.cookie, 'POST', '/tournaments', settings())).status, 201);
    assert.equal((await call(admin.cookie, 'PUT', at, { value: false })).status, 204);
    assert.equal(await code(call(gracz.cookie, 'POST', '/tournaments', settings())), '403 NOT_ORGANIZER');
    // Swój istniejący turniej nadal prowadzi.
    assert.equal((await call(gracz.cookie, 'POST', '/tournaments/zimowy-puchar-lodzi/publish')).status, 200);
    assert.equal(await code(call(admin.cookie, 'PUT', `/admin/accounts/${admin.id}/organizer`, { value: false })), '409 IS_ADMIN');
    assert.equal(await code(call(admin.cookie, 'PUT', '/admin/accounts/999999/organizer', { value: true })), '404 NOT_FOUND');
  });

  test('wyszukiwanie graczy: po nicku i SteamID, tylko dla organizatorów', async () => {
    const owner = await organizer();
    const gracz = await user('Żółw_100%');
    await user('Zolwik');
    const find = async (query: string, cookie = owner.cookie) => {
      const found = await call<Person[]>(cookie, 'GET', `/people?q=${encodeURIComponent(query)}`);
      return found.status === 200 ? found.body.map((person) => person.nick) : found.status;
    };
    assert.equal(await find('Żółw', gracz.cookie), 403);
    assert.deepEqual(await find('w_1'), ['Żółw_100%']);
    assert.deepEqual(await find('0%'), ['Żółw_100%']);
    assert.deepEqual(await find('%%'), []);
    assert.deepEqual(await find("' OR 1=1 -- "), []);
    const steamId = await steamIdOf(gracz.id);
    assert.deepEqual(await find(`https://steamcommunity.com/profiles/${steamId}/`), ['Żółw_100%']);
    assert.equal(await find('x'), 400);
  });

  test('ban: blokuje zgłoszenie, przyjęcie i start, a wygasły nie', async () => {
    const admin = await administrator();
    const { owner, path } = await published(bracket(4));
    const ban = (id: string, body: object) => call(admin.cookie, 'PUT', `/admin/bans/${id}`, body);
    const teams = [];
    for (const name of ['Alfa', 'Beta', 'Gama', 'Delta']) teams.push(await squad(name));
    const cheater = await steamIdOf(teams[0]!.ids[2]!);
    for (const body of [{}, { reason: '' }, { reason: 'x', expiresAt: inDays(-1) }]) {
      assert.equal((await ban(cheater, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(await code(ban(await steamIdOf(admin.id), { reason: 'x' })), '409 IS_ADMIN');

    assert.equal((await ban(cheater, { reason: 'Cheaty' })).status, 204);
    assert.equal(await code(register(path, teams[0]!)), '409 PLAYER_BANNED');
    assert.equal((await call(admin.cookie, 'DELETE', `/admin/bans/${cheater}`)).status, 204);
    const ids = [];
    for (const team of teams) ids.push(idOf((await register(path, team)).body, team));
    const accept = (id: number) => call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });

    await ban(cheater, { reason: 'Cheaty', expiresAt: inDays(1) });
    assert.equal(await code(accept(ids[0]!)), '409 PLAYER_BANNED');
    await run(db, 'UPDATE bans SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE');
    for (const id of ids) assert.equal((await accept(id)).status, 200);
    await ban(cheater, { reason: 'Cheaty' });
    assert.equal(await code(call(owner.cookie, 'POST', `${path}/start`)), '409 PLAYER_BANNED');

    // Powód widzi tylko zbanowany i administrator.
    const player = await user('Alfa-2');
    assert.deepEqual((await call<Session>(player.cookie, 'GET', '/session')).body.user!.ban, { reason: 'Cheaty', expiresAt: null });
    assert.ok(!JSON.stringify((await call('', 'GET', `/teams/${teams[0]!.teamId}`)).body).includes('Cheaty'));
    await ban(STEAM_ID, { reason: 'Bez konta' });
    const listed = (await call<Account[]>(admin.cookie, 'GET', '/admin/accounts')).body;
    assert.deepEqual(listed.map((entry) => [entry.nick, entry.ban?.reason ?? null]),
      [['admin', null], ['Alfa-2', 'Cheaty'], ['organizator', null], ['', 'Bez konta']]);

    // Organizator ratuje start, podmieniając gracza.
    const sub = await user('zmiennik');
    assert.equal((await call(owner.cookie, 'PUT', `${path}/registrations/${ids[0]}/players/${player.id}`, { replacementId: sub.id })).status, 200);
    assert.equal((await call(owner.cookie, 'POST', `${path}/start`)).status, 200);
  });

  test('ban przeżywa usunięcie konta i ponowne logowanie', async () => {
    const admin = await administrator();
    const player = await user('oszust');
    await call(admin.cookie, 'PUT', `/admin/bans/${await steamIdOf(player.id)}`, { reason: 'Cheaty' });
    assert.equal((await removeAccount(player.cookie)).status, 204);
    const again = await user('oszust');
    assert.notEqual(again.id, player.id);
    assert.equal((await call<Session>(again.cookie, 'GET', '/session')).body.user!.ban!.reason, 'Cheaty');
  });

  const casesOf = async (cookie: string) => (await call<Moderation>(cookie, 'GET', '/admin/moderation')).body;
  const pending = async (cookie: string) => (await call<Session>(cookie, 'GET', '/session')).body.user!.toModerate;

  test('zgłoszenia: jedno na drużynę lub turniej, widzi je administrator i zamyka razem', async () => {
    const admin = await administrator();
    const { path } = await published(bracket(4));
    const team = await squad('Wilki');
    const [jan, ola] = [await user('jan'), await user('ola')];
    const at = `/teams/${team.teamId}/report`;
    assert.equal(await code(call('', 'POST', at, { reason: 'x' })), '401 NOT_LOGGED_IN');
    for (const reason of ['', ' ', 'x'.repeat(501), 5]) assert.equal(await code(call(jan.cookie, 'POST', at, { reason })), '400 INVALID_INPUT');
    assert.equal(await code(call(jan.cookie, 'POST', '/teams/999999/report', { reason: 'x' })), '404 NOT_FOUND');
    assert.equal(await code(call(jan.cookie, 'POST', '/tournaments/nie-ma/report', { reason: 'x' })), '404 NOT_FOUND');
    assert.equal((await call(jan.cookie, 'POST', at, { reason: 'Obraźliwa nazwa' })).status, 204);
    assert.equal(await code(call(jan.cookie, 'POST', at, { reason: 'Znowu' })), '409 REPORT_PENDING');
    assert.equal((await call(ola.cookie, 'POST', at, { reason: 'Mnie też razi' })).status, 204);
    assert.equal((await call(jan.cookie, 'POST', `${path}/report`, { reason: 'Fałszywe nagrody' })).status, 204);

    assert.equal(await code(call(jan.cookie, 'GET', '/admin/moderation')), '403 NOT_ADMIN');
    assert.deepEqual([await pending(jan.cookie), await pending(admin.cookie)], [0, 2]);
    const { reports } = await casesOf(admin.cookie);
    assert.deepEqual(reports.map(({ kind, name, path: link, entries }) => [kind, name, link, entries.map((entry) => `${entry.reporter}: ${entry.reason}`)]), [
      ['teams', 'Wilki', `/druzyny/${team.teamId}`, ['jan: Obraźliwa nazwa', 'ola: Mnie też razi']],
      ['tournaments', 'Zimowy Puchar Łodzi', path.replace('/tournaments/', '/turnieje/'), ['jan: Fałszywe nagrody']],
    ]);
    assert.equal(await code(call(jan.cookie, 'DELETE', `/admin/reports/teams/${team.teamId}`)), '403 NOT_ADMIN');
    assert.equal(await code(call(admin.cookie, 'DELETE', '/admin/reports/users/1')), '404 NOT_FOUND');
    assert.equal((await call(admin.cookie, 'DELETE', `/admin/reports/teams/${team.teamId}`)).status, 204);
    const after = await casesOf(admin.cookie);
    assert.deepEqual([after.reports.length, after.log[0]!.action, after.log[0]!.subject], [1, 'reports_close', 'Wilki']);
    // Zamkniętą sprawę można zgłosić ponownie, a usunięcie konta kasuje zgłoszenia autora.
    assert.equal((await call(jan.cookie, 'POST', at, { reason: 'Dalej źle' })).status, 204);
    assert.equal((await removeAccount(jan.cookie)).status, 204);
    assert.equal(await pending(admin.cookie), 0);
  });

  test('zgłoszenia: najwyżej dziesięć otwartych naraz', async () => {
    const jan = await user('jan');
    const ids = [];
    for (let i = 1; i <= 11; i++) ids.push((await squad(`Ekipa${i}`, 1)).teamId);
    const results = await Promise.all(ids.map((id) => call(jan.cookie, 'POST', `/teams/${id}/report`, { reason: 'x' })));
    assert.deepEqual(results.map(({ status }) => status).sort(), [...Array(10).fill(204), 409]);
  });

  test('wniosek o rolę organizatora: przyjęcie, odmowa i ponowna prośba po czasie', async () => {
    const admin = await administrator();
    const [jan, ola] = [await user('jan'), await user('ola')];
    const ask = (cookie: string, note = 'Liga szkolna') => call<OrganizerRequest & { error: { code: string } }>(cookie, 'POST', '/organizer-request', { note });
    const decide = (id: number, accept: unknown, cookie = admin.cookie) => call(cookie, 'PUT', `/admin/organizer-requests/${id}`, { accept });
    assert.equal(await code(ask(jan.cookie, '')), '400 INVALID_INPUT');
    assert.deepEqual((await ask(jan.cookie)).body, { status: 'pending', againAt: null });
    await ask(ola.cookie, 'Tajne plany');
    assert.equal(await code(ask(jan.cookie)), '409 REQUEST_PENDING');
    assert.equal(await code(decide(jan.id, true, jan.cookie)), '403 NOT_ADMIN');
    assert.equal(await code(decide(jan.id, 'tak')), '400 INVALID_INPUT');
    assert.deepEqual((await casesOf(admin.cookie)).requests.map(({ user: { nick }, note }) => [nick, note]), [['jan', 'Liga szkolna'], ['ola', 'Tajne plany']]);

    assert.equal((await decide(jan.id, true)).status, 204);
    assert.equal(await code(decide(jan.id, true)), '404 NOT_FOUND');
    assert.equal((await call(jan.cookie, 'POST', '/tournaments', settings())).status, 201);
    assert.equal(await code(ask(jan.cookie)), '409 IS_ORGANIZER');

    assert.equal((await decide(ola.id, false)).status, 204);
    const state = (await call<OrganizerRequest>(ola.cookie, 'GET', '/organizer-request')).body;
    assert.equal(state.status, 'rejected');
    assert.ok(Date.parse(state.againAt!) > Date.now() + 13 * 86_400_000);
    assert.equal(await code(ask(ola.cookie)), '409 REQUEST_TOO_SOON');
    assert.ok(!JSON.stringify(await rows(db, 'SELECT * FROM organizer_requests')).includes('Tajne'));
    await run(db, 'UPDATE organizer_requests SET rejected_at = UTC_TIMESTAMP() - INTERVAL 15 DAY');
    assert.equal((await ask(ola.cookie)).status, 201);
    // Nadanie roli z listy graczy zamyka też wniosek.
    await call(admin.cookie, 'PUT', `/admin/accounts/${ola.id}/organizer`, { value: true });
    const { requests, log } = await casesOf(admin.cookie);
    assert.deepEqual([requests, log.map(({ action, subject }) => `${action} ${subject}`)],
      [[], ['organizer_grant ola', 'request_reject ola', 'organizer_grant jan']]);
    await removeAccount(ola.cookie);
    assert.ok(!JSON.stringify((await casesOf(admin.cookie)).log).includes('ola'));
  });

  test('ukryty turniej: tylko organizatorzy i administrator, a po odkryciu wraca', async () => {
    const admin = await administrator();
    const { owner, path, act, own, state, captains, squads } = await running(4, bracket(4));
    const { a } = await captains('r1m1');
    await call(owner.cookie, 'PUT', `${path}/image`, PNG, { 'content-type': 'image/png' });
    const { imageUrl } = await state();
    const hide = (cookie: string, reason: unknown) => act(cookie, 'PUT', '/hidden', { reason });
    const image = (cookie = '') => fetch(base + imageUrl, { headers: { cookie } });
    const teamId = [...squads.values()][0]!.teamId;
    const onTeam = async () => (await call<TeamProfile>('', 'GET', `/teams/${teamId}/profile`)).body.history.length;
    const listed = async (cookie = '') => (await call<TournamentSummary[]>(cookie, 'GET', '/tournaments')).body.map(({ isHidden }) => isHidden);
    assert.equal(await code(hide(owner.cookie, 'x')), '403 NOT_ADMIN');
    for (const reason of ['', undefined, 'x'.repeat(301)]) assert.equal(await code(hide(admin.cookie, reason)), '400 INVALID_INPUT');
    assert.deepEqual([await onTeam(), await listed()], [1, [false]]);

    assert.equal((await hide(admin.cookie, 'Fałszywe nagrody')).body.hiddenReason, 'Fałszywe nagrody');
    for (const cookie of ['', a]) {
      assert.equal(await code(act(cookie, 'GET', '')), '404 NOT_FOUND');
      assert.equal((await act(cookie, 'GET', '/stats')).status, 404);
      assert.equal((await image(cookie)).status, 404);
      assert.deepEqual(await listed(cookie), []);
    }
    assert.equal(await code(act(a, 'POST', '/stages/1/matches/r1m1/reports', maps('A'))), '404 NOT_FOUND');
    assert.match((await image(owner.cookie)).headers.get('cache-control')!, /^private/);
    assert.deepEqual([await onTeam(), await listed(owner.cookie), (await state()).hiddenReason], [0, [true], 'Fałszywe nagrody']);
    // Zakończony ukryty turniej nie trafia do archiwum.
    for (const key of ['r1m1', 'r1m2', 'r2m1']) assert.equal((await own('PUT', `/stages/1/matches/${key}/result`, maps('A'))).status, 200);
    const archived = async () => (await call<Archive>('', 'GET', '/archive')).body.tournaments.length;
    assert.deepEqual([await archived(), await listed()], [0, []]);
    assert.equal((await casesOf(admin.cookie)).hidden.length, 1);
    await hide(admin.cookie, null);
    assert.deepEqual([await archived(), await listed(), (await act('', 'GET', '')).body.hiddenReason], [1, [false], null]);
    assert.deepEqual((await casesOf(admin.cookie)).log.map(({ action }) => action), ['tournament_show', 'tournament_hide']);
  });

  test('administrator nie widzi szkiców i poprawia cudze drużyny', async () => {
    const admin = await administrator();
    const owner = await organizer();
    const { slug } = (await call<Tournament>(owner.cookie, 'POST', '/tournaments', settings())).body;
    assert.equal(await code(call(admin.cookie, 'GET', `/tournaments/${slug}`)), '404 NOT_FOUND');
    assert.equal(await code(call(admin.cookie, 'PUT', `/tournaments/${slug}/hidden`, { reason: 'x' })), '404 NOT_FOUND');

    const [team, other] = [await squad('Brzydka'), await squad('Wilki')];
    const at = `/admin/teams/${team.teamId}`;
    await call(team.cookie, 'PUT', `/teams/${team.teamId}/logo`, PNG, { 'content-type': 'image/png' });
    for (const [method, path] of [['PUT', at], ['DELETE', `${at}/logo`]] as const) {
      assert.equal(await code(call(other.cookie, method, path, { name: 'Ładna', tag: 'LAD' })), '403 NOT_ADMIN');
    }
    assert.equal(await code(call(admin.cookie, 'PUT', at, { name: 'Wilki', tag: 'LAD' })), '409 NAME_TAKEN');
    assert.equal(await code(call(admin.cookie, 'PUT', at, { name: 'Ładna', tag: '!' })), '400 INVALID_INPUT');
    assert.equal((await call(admin.cookie, 'PUT', at, { name: 'Ładna', tag: 'LAD' })).status, 204);
    assert.equal((await call(admin.cookie, 'DELETE', `${at}/logo`)).status, 204);
    const shown = (await call<Team>('', 'GET', `/teams/${team.teamId}`)).body;
    assert.deepEqual([shown.name, shown.tag, shown.logoUrl], ['Ładna', 'LAD', null]);
    assert.deepEqual((await casesOf(admin.cookie)).log.map(({ action, subject }) => [action, subject]),
      [['team_logo', 'Ładna'], ['team_rename', 'Brzydka (TAG) → Ładna (LAD)']]);
  });

  const ranking = async (kind: 'teams' | 'players', period = 'year') =>
    (await call<RankingEntry[]>('', 'GET', `/rankings/${kind}?period=${period}`)).body;
  const playerOf = async (id: number) => (await call<PlayerProfile>('', 'GET', `/players/${id}`)).body;

  test('ranking i profile: punkty po końcu turnieju, korekta i usunięcie konta', async () => {
    const { own, squads, match } = await running(4, bracket(4));
    const teamOf = (id: number | null) => squads.get(id!)!;
    const { teamA, teamB } = await match('r1m1');
    const [winner, loser] = [teamOf(teamA), teamOf(teamB)];
    const profile = async (id: number) => (await call<TeamProfile>('', 'GET', `/teams/${id}/profile`)).body;
    assert.deepEqual([await ranking('teams'), await ranking('players')], [[], []]);
    await own('PUT', '/stages/1/matches/r1m1/result', maps('A'));
    const early = await profile(winner.teamId);
    assert.deepEqual([early.ranking, early.record, early.history[0]!.place], [null, { tournaments: 1, titles: 0, won: 1, lost: 0 }, null]);

    await own('PUT', '/stages/1/matches/r1m2/result', { walkover: 'A' });
    await own('PUT', '/stages/1/matches/r2m1/result', maps('A'));
    const teams = await ranking('teams');
    assert.deepEqual(teams.map(({ position, points, titles, won, lost }) => [position, points, titles, won, lost]), [[1, 40, 1, 2, 0], [2, 26, 0, 1, 1]]);
    assert.equal(teams[0]!.id, winner.teamId);
    const players = await ranking('players');
    assert.deepEqual([players.length, players.filter(({ position }) => position === 1).length, players[5]!.position], [10, 5, 6]);
    assert.deepEqual(new Set(players.slice(0, 5).map(({ id }) => id)), new Set(winner.ids));

    const best = await profile(winner.teamId);
    assert.deepEqual([best.ranking, best.matches.map(({ won, score }) => [won, score])], [{ position: 1, points: 40 }, [[true, [13, 7]], [true, [13, 7]]]]);
    const worst = await profile(loser.teamId);
    assert.deepEqual([worst.ranking, worst.history.map(({ place, points, teams: count }) => [place, points, count]), worst.matches[0]!.score, worst.matches[0]!.opponent!.id],
      [null, [[{ from: 3, to: 4 }, 0, 4]], [7, 13], winner.teamId]);
    const person = await playerOf(winner.ids[2]!);
    assert.deepEqual([person.ranking, person.record.titles, person.history[0]!.team.id, person.teams[0]!.id, person.stats, 'isCaptain' in person.teams[0]!],
      [{ position: 1, points: 40 }, 1, winner.teamId, winner.teamId, null, false]);

    // Korekta finału od razu przestawia ranking.
    await own('PUT', '/stages/1/matches/r2m1/result', maps('B'));
    assert.deepEqual((await ranking('teams')).map(({ id, points }) => [id === winner.teamId, points]), [[false, 40], [true, 26]]);

    const gone = await user('Team1-1');
    assert.equal((await removeAccount(gone.cookie)).status, 204);
    assert.equal(await code(call('', 'GET', `/players/${gone.id}`)), '404 NOT_FOUND');
    assert.ok((await ranking('players')).every(({ id }) => id !== gone.id));
    assert.equal(await code(call('', 'GET', '/teams/999999/profile')), '404 NOT_FOUND');
    assert.equal(await code(call('', 'GET', '/rankings/teams?period=x')), '400 INVALID_INPUT');
  });

  test('ranking: bez rezerwowych, banów, starych, ukrytych i wyłączonych turniejów', async () => {
    const admin = await administrator();
    const { own, act, owner, squads, match } = await running(4, bracket(4));
    for (const key of ['r1m1', 'r1m2', 'r2m1']) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    const best = squads.get((await match('r2m1')).winner!)!;
    const [reserve, banned] = [best.ids[1]!, best.ids[2]!];
    await run(db, "UPDATE registration_players SET role = 'substitute' WHERE user_id = ?", [reserve]);
    await run(db, "INSERT INTO bans (steam_id, reason) VALUES (?, 'x')", [await steamIdOf(banned)]);
    const listed = (await ranking('players')).map(({ id }) => id);
    assert.deepEqual([listed.length, listed.includes(reserve), listed.includes(banned)], [8, false, false]);
    const spare = await playerOf(reserve);
    assert.deepEqual([spare.ranking, spare.record.tournaments, spare.history.map(({ role, points }) => [role, points])], [null, 0, [['substitute', 0]]]);

    await run(db, 'UPDATE tournaments SET finished_at = UTC_TIMESTAMP() - INTERVAL 13 MONTH');
    assert.deepEqual([(await ranking('teams')).length, (await ranking('teams', 'all')).length], [0, 2]);
    await run(db, 'UPDATE tournaments SET finished_at = UTC_TIMESTAMP()');

    const rank = (cookie: string, ranked: unknown) => act(cookie, 'PUT', '/ranked', { ranked });
    assert.equal(await code(rank(owner.cookie, false)), '403 NOT_ADMIN');
    assert.equal(await code(rank(admin.cookie, 'nie')), '400 INVALID_INPUT');
    for (let i = 0; i < 2; i++) assert.equal((await rank(admin.cookie, false)).body.ranked, false);
    assert.deepEqual([await ranking('teams'), (await casesOf(admin.cookie)).log.map(({ action }) => action)], [[], ['tournament_unrank']]);
    const { history } = await playerOf(best.id);
    assert.deepEqual(history.map(({ ranked, points, place }) => [ranked, points, place]), [[false, 0, { from: 1, to: 1 }]]);
    await rank(admin.cookie, true);
    assert.equal((await ranking('teams')).length, 2);
    await act(admin.cookie, 'PUT', '/hidden', { reason: 'x' });
    assert.deepEqual([await ranking('teams'), (await playerOf(best.id)).history], [[], []]);
  });

  test('ranking statystyk: od trzech oficjalnych map', async () => {
    const { own, state, squads } = await running(4, settings({ maxTeams: 4, stages: [{ format: 'groups', bestOf: 1, groups: 1, advance: 1 }] }));
    const { matches } = (await state()).play[0]!;
    const [stage] = await rows<{ id: number }>(db, 'SELECT id FROM stages');
    const [teamId, { ids: [star, partner] }] = [...squads][0]!;
    const line = (id: number, side: string, kills: number) => ({ id, side, rounds: 20, kills, deaths: 10, assists: 2, damage: kills * 90, headshots: 5, k2: 0, k3: 0, k4: 0, k5: 0 });
    let games = 0;
    for (const { key, teamA, teamB } of matches) {
      await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
      if (teamA !== teamId && teamB !== teamId) continue;
      const side = teamA === teamId ? 'A' : 'B';
      // Partner zagrał tylko dwie mapy, więc nie wchodzi do rankingu.
      const players = [line(star!, side, 20), ...(games++ < 2 ? [line(partner!, side, 10)] : [])];
      await run(db, `INSERT INTO map_stats (stage_id, match_key, map_index, team_a, team_b, map, score_a, score_b, players, rounds)
        VALUES (?, ?, 0, ?, ?, 'Mirage', 13, 7, ?, '[]')`, [stage!.id, key, teamA, teamB, JSON.stringify(players)]);
    }
    const list = async () => (await call<PlayerStats[]>('', 'GET', '/rankings/stats')).body.map(({ id, maps: count, kills }) => [id, count, kills]);
    assert.deepEqual(await list(), [[star, 3, 60]]);
    const { stats, maps: played, record } = await playerOf(star!);
    assert.deepEqual([stats!.kills, stats!.maps, played], [60, 3, [{ map: 'Mirage', won: record.won, lost: record.lost }]]);
    // Mapa niezgodna z wynikiem przestaje się liczyć mimo pamiętanych wyników.
    await run(db, 'UPDATE map_stats SET score_b = 8 LIMIT 1');
    assert.deepEqual(await list(), []);
  });

  const WEBHOOK = `https://discord.com/api/webhooks/123456789012345678/${'aB-_'.repeat(17)}`;
  const noticesOf = async (cookie: string) => (await call<Notice[]>(cookie, 'GET', '/notifications')).body;
  const kindsOf = async (cookie: string) => (await noticesOf(cookie)).filter(({ read }) => !read).map(({ kind }) => kind);
  const readAll = async (cookie: string) => call(cookie, 'PUT', '/notifications/read', { upTo: 2 ** 40 });
  const turn = () => runTurn(db, { ...loadConfig({ APP_URL: ORIGIN, DATABASE_URL: url! }) }, fakeSteam);

  test('powiadomienia: zgłoszenie, decyzja, nowy rywal i licznik', async () => {
    const { owner, path } = await published(bracket(4));
    const teams = [];
    for (const name of ['Alfa', 'Beta', 'Gama', 'Delta', 'Rezerwa']) teams.push(await squad(name));
    const ids: number[] = [];
    for (const team of teams) ids.push(idOf((await register(path, team)).body, team));
    assert.equal(await code(call('', 'GET', '/notifications')), '401 NOT_LOGGED_IN');
    assert.deepEqual((await noticesOf(owner.cookie)).map(({ kind, teams: names }) => [kind, ...names]),
      ['Rezerwa', 'Delta', 'Gama', 'Beta', 'Alfa'].map((name) => ['signup', name]));
    for (const id of ids.slice(0, 4)) await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
    assert.deepEqual(await kindsOf(teams[0]!.cookie), ['accepted']);
    const player = await user('Alfa-2');
    assert.deepEqual(await kindsOf(player.cookie), []);

    assert.equal((await call(owner.cookie, 'POST', `${path}/start`)).status, 200);
    assert.deepEqual(await kindsOf(teams[4]!.cookie), ['rejected']);
    const [first] = await noticesOf(player.cookie);
    assert.deepEqual([first!.kind, first!.teams.length, first!.teams.includes('Alfa')], ['opponent', 2, true]);
    const unread = async (cookie: string) => (await call<Session>(cookie, 'GET', '/session')).body.user!.unread;
    assert.equal(await unread(player.cookie), 1);
    assert.equal(await code(call(player.cookie, 'PUT', '/notifications/read', { upTo: 'x' })), '400 INVALID_INPUT');
    await call(player.cookie, 'PUT', '/notifications/read', { upTo: first!.id - 1 });
    assert.equal(await unread(player.cookie), 1);
    await call(player.cookie, 'PUT', '/notifications/read', { upTo: first!.id });
    assert.equal(await unread(player.cookie), 0);
    assert.equal(await unread(teams[0]!.cookie), 2);
    // Ukryty turniej znika z powiadomień, a konto zabiera swoje ze sobą.
    await run(db, "UPDATE tournaments SET hidden_reason = 'x'");
    assert.deepEqual([await unread(teams[0]!.cookie), await noticesOf(teams[0]!.cookie)], [0, []]);
    await run(db, 'UPDATE tournaments SET hidden_reason = NULL');
    assert.equal((await removeAccount(player.cookie)).status, 204);
    assert.equal((await rows(db, 'SELECT id FROM notifications WHERE user_id = ?', [player.id])).length, 0);
  });

  test('powiadomienia: terminy, wynik do potwierdzenia, spór, wezwanie i ogłoszenie', async () => {
    const { owner, act, own, captains, squads } = await running(4, { ...bracket(4), captainDates: true });
    const { a, b } = await captains('r1m1');
    const at = '/stages/1/matches/r1m1';
    const clear = async () => { for (const cookie of [a, b, owner.cookie]) await readAll(cookie); };
    await clear();
    const date = inDays(2);
    await act(a, 'PUT', `${at}/proposal`, { scheduledAt: date });
    assert.deepEqual([await kindsOf(a), await kindsOf(b)], [[], ['proposal']]);
    await act(b, 'POST', `${at}/proposal/accept`, { scheduledAt: date });
    assert.deepEqual([await kindsOf(a), await kindsOf(b)], [['date'], ['proposal']]);
    // Nowszy termin zastępuje nieprzeczytany, a ten sam nie wysyła nic.
    const later = inDays(3);
    for (let i = 0; i < 2; i++) assert.equal((await own('PUT', `${at}/schedule`, { scheduledAt: later })).status, 200);
    const [latest] = await noticesOf(a);
    assert.deepEqual([await kindsOf(a), Math.abs(Date.parse(latest!.at!) - Date.parse(later)) < 1000], [['date'], true]);
    await clear();
    await own('PUT', `${at}/schedule`, { scheduledAt: null });
    assert.deepEqual(await kindsOf(a), ['date_off']);
    await clear();

    await act(a, 'POST', `${at}/call`, { note: 'Tajna uwaga' });
    assert.deepEqual([await kindsOf(owner.cookie), await kindsOf(b)], [['call'], []]);
    assert.ok(!JSON.stringify(await noticesOf(owner.cookie)).includes('Tajna'));
    await act(a, 'POST', `${at}/reports`, maps('A'));
    assert.deepEqual([await kindsOf(a), await kindsOf(b)], [[], ['report']]);
    const report = (await own('GET', '')).body.play[0]!.matches.find(({ key }) => key === 'r1m1')!.report!;
    await turn();
    assert.deepEqual(await kindsOf(b), ['report']);
    await run(db, 'UPDATE result_reports SET created_at = UTC_TIMESTAMP() - INTERVAL 2 HOUR');
    await turn();
    await turn();
    assert.deepEqual(await kindsOf(b), ['report_reminder', 'report']);
    await act(b, 'POST', `${at}/dispute`, { reportId: report.id, note: 'Nie' });
    assert.deepEqual(await kindsOf(owner.cookie), ['dispute', 'call']);
    await clear();
    await own('POST', '/announcements', { text: 'Przerwa' });
    await own('POST', '/announcements', { text: 'Koniec przerwy' });
    assert.deepEqual([await kindsOf([...squads.values()][3]!.cookie).then((kinds) => kinds.slice(0, 2)), await kindsOf(owner.cookie)],
      [['announcement', 'announcement'], []]);
  });

  test('powiadomienia: awans do następnej fazy i jedno na start grup', async () => {
    const { own, squads, state } = await running(8, settings({
      stages: [{ format: 'groups', bestOf: 1, groups: 2, advance: 2 }, { format: 'single_elimination', bestOf: 1, finalBestOf: 1, thirdPlace: false }],
    }));
    const cookies = [...squads.values()].map(({ cookie }) => cookie);
    for (const cookie of cookies) assert.deepEqual(await kindsOf(cookie), ['start', 'accepted']);
    for (const cookie of cookies) await readAll(cookie);
    for (const { key } of (await state()).play[0]!.matches) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    const seeds = (await state()).nextSeeds!;
    assert.equal((await own('POST', '/next-stage', { registrationIds: seeds })).status, 200);
    for (const [id, { cookie }] of squads) {
      assert.deepEqual(await kindsOf(cookie), seeds.includes(id) ? ['opponent', 'advance'] : [], String(id));
    }
  });

  test('przypomnienia: mecz i start turnieju za mniej niż godzinę, każde raz', async () => {
    const { own, captains } = await running(4, bracket(4));
    const { a } = await captains('r1m1');
    const in30 = () => new Date(Date.now() + 30 * 60_000).toISOString();
    const at = '/stages/1/matches/r1m1/schedule';
    await own('PUT', at, { scheduledAt: inDays(1) });
    await readAll(a);
    await turn();
    assert.deepEqual(await kindsOf(a), []);
    await own('PUT', at, { scheduledAt: in30() });
    // Finał nie ma jeszcze pary, więc nie ma komu przypominać.
    await own('PUT', '/stages/1/matches/r2m1/schedule', { scheduledAt: in30() });
    await Promise.all([turn(), turn(), turn()]);
    await turn();
    assert.deepEqual(await kindsOf(a), ['soon', 'date']);
    await readAll(a);
    await turn();
    assert.deepEqual(await kindsOf(a), []);

    const { path, owner } = await published({ ...bracket(4), name: 'Drugi' });
    const [here, away] = [await squad('Obecni'), await squad('Nieobecni')];
    for (const team of [here, away]) {
      const id = idOf((await register(path, team)).body, team);
      await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
      if (team === here) await call(owner.cookie, 'PUT', `${path}/registrations/${id}/check-in`, { checkedIn: true });
      await readAll(team.cookie);
    }
    await run(db, "UPDATE tournaments SET starts_at = UTC_TIMESTAMP() + INTERVAL 30 MINUTE WHERE status = 'published'");
    await turn();
    await turn();
    assert.deepEqual([await kindsOf(here.cookie), await kindsOf(away.cookie)], [[], ['check_in']]);
    await run(db, 'UPDATE notifications SET created_at = UTC_TIMESTAMP() - INTERVAL 31 DAY');
    await turn();
    assert.deepEqual(await noticesOf(away.cookie), []);
  });

  test('Discord: łączy organizator, adres jest tajny, a wiadomości idą zbiorczo', async () => {
    const { owner, own, act, captains, path } = await running(4, bracket(4));
    const { a } = await captains('r1m1');
    const link = (address: string, cookie = owner.cookie) => act(cookie, 'PUT', '/discord', { url: address });
    for (const bad of ['x', 'http://127.0.0.1/api/webhooks/1', WEBHOOK.replace('discord.com', 'discord.com.evil.pl'),
      WEBHOOK.replace('https://', 'https://x@evil.pl/'), `${WEBHOOK}/../../x`]) {
      assert.equal(await code(link(bad)), '400 INVALID_INPUT', bad);
    }
    assert.equal(await code(link(WEBHOOK, a)), '403 NOT_MANAGER');
    assert.equal(discordSent.length, 0);
    discordSays = 404;
    assert.equal(await code(link(WEBHOOK)), '409 DISCORD_FAILED');
    discordSays = 204;
    const linked = await link(WEBHOOK);
    assert.equal(linked.body.discord, true);
    assert.ok(!JSON.stringify(linked.body).includes('webhooks'));
    assert.equal((await act(a, 'GET', '')).body.discord, false);
    discordSent = [];

    await run(db, "UPDATE teams SET name = '@everyone **[x](y)' WHERE name = 'Team1'");
    for (const key of ['r1m1', 'r1m2']) await own('PUT', `/stages/1/matches/${key}/result`, maps('A'));
    await own('POST', '/announcements', { text: 'Gramy dalej' });
    discordSays = 500;
    await turn();
    discordSays = 204;
    await turn();
    await turn();
    assert.equal(discordSent.length, 2);
    const { content } = discordSent[1]!;
    assert.equal(content, discordSent[0]!.content);
    assert.ok(content.includes(`${ORIGIN}${path.replace('/tournaments/', '/turnieje/')}`));
    assert.equal(content.match(/Wynik: /g)!.length, 2);
    assert.match(content, /Nowa para: /);
    assert.match(content, /Ogłoszenie:\*\* Gramy dalej/);
    assert.ok(content.includes('\\@everyone \\*\\*\\[x\\]\\(y\\)'), content);
    await own('PUT', '/stages/1/matches/r2m1/result', maps('A'));
    await turn();
    assert.match(discordSent[2]!.content, /Koniec turnieju\.\*\* Wygrywa/);

    // Usunięty webhook odłącza się sam, a ukryty turniej milczy.
    await run(db, "UPDATE tournaments SET hidden_reason = 'x'");
    await own('POST', '/announcements', { text: 'Ukryte' });
    await turn();
    assert.equal(discordSent.length, 3);
    await run(db, 'UPDATE tournaments SET hidden_reason = NULL');
    await own('POST', '/announcements', { text: 'Jeszcze coś' });
    discordSays = 404;
    await turn();
    assert.equal((await own('GET', '')).body.discord, false);
    assert.equal((await rows(db, 'SELECT id FROM discord_outbox')).length, 0);
  });

  test('ban: zbanowany nie zmienia niczego, co widzą inni', async () => {
    const admin = await administrator();
    const { owner, path } = await published(bracket(4));
    const team = await squad('Wilki');
    for (const { id } of [owner, team]) await call(admin.cookie, 'PUT', `/admin/bans/${await steamIdOf(id)}`, { reason: 'x' });
    const png = { 'content-type': 'image/png' };
    const blocked: [string, string, string, object?, Record<string, string>?][] = [
      [team.cookie, 'POST', '/teams', { name: 'Nowa', tag: 'NOW' }],
      [team.cookie, 'PATCH', `/teams/${team.teamId}`, { name: 'Nowa', tag: 'NOW' }],
      [team.cookie, 'PUT', `/teams/${team.teamId}/logo`, PNG, png],
      [team.cookie, 'POST', `${path}/report`, { reason: 'x' }],
      [team.cookie, 'POST', '/organizer-request', { note: 'x' }],
      [owner.cookie, 'POST', '/tournaments', settings()],
      [owner.cookie, 'PUT', path, settings()],
      [owner.cookie, 'POST', `${path}/publish`],
      [owner.cookie, 'PUT', `${path}/details`, { description: 'x', prizes: [], endsAt: null }],
      [owner.cookie, 'PUT', `${path}/image`, PNG, png],
      [owner.cookie, 'POST', `${path}/announcements`, { text: 'x' }],
      [owner.cookie, 'POST', `/teams/${team.teamId}/report`, { reason: 'x' }],
    ];
    for (const [cookie, method, at, body, headers] of blocked) {
      assert.equal(await code(call(cookie, method, at, body, headers)), '403 BANNED', `${method} ${at}`);
    }
    await call(admin.cookie, 'DELETE', `/admin/bans/${await steamIdOf(team.id)}`);
    assert.equal((await call(team.cookie, 'PATCH', `/teams/${team.teamId}`, { name: 'Nowa', tag: 'NOW' })).status, 200);
  });

  test('sędzia: wyniki, spory, veto i terminy, ale nie swojego meczu ani ustawień', async () => {
    const { act, own, match, captains, squads, path } = await running(4, { ...bracket(4), mapPool: ACTIVE_DUTY });
    const outsider = await user('sedzia');
    const { teamA } = await match('r1m1');
    const player = await user(`${(await own('GET', '')).body.registrations.find((entry) => entry.id === teamA)!.team.name}-3`);
    const { a: captain } = await captains('r1m2');
    const captainId = [...squads.values()].find((team) => team.cookie === captain)!.id;
    const one = '/stages/1/matches/r1m1';
    const two = '/stages/1/matches/r1m2';
    assert.equal(await code(act(outsider.cookie, 'PUT', `${one}/result`, maps('A'))), '403 NOT_JUDGE');
    assert.equal(await code(act(outsider.cookie, 'PUT', `/judges/${outsider.id}`)), '403 NOT_MANAGER');
    for (const id of [outsider.id, player.id, captainId]) assert.equal((await own('PUT', `/judges/${id}`)).status, 200);
    await own('PUT', `/judges/${outsider.id}`);
    assert.equal(await code(own('PUT', '/judges/999999')), '404 NOT_FOUND');
    assert.equal((await act('', 'GET', '')).body.judges.length, 3);

    assert.equal(await code(act(player.cookie, 'PUT', `${one}/result`, maps('A'))), '403 OWN_MATCH');
    assert.equal(await code(act(captain, 'PUT', `${two}/result`, maps('A'))), '403 OWN_MATCH');
    const seen = (await act(player.cookie, 'GET', '')).body;
    assert.deepEqual([seen.canJudge, seen.canManage, ...seen.play[0]!.matches.map((entry) => entry.canJudge)], [true, false, false, true, true]);
    // Sędzia-kapitan w swoim meczu nadal rusza się tylko za siebie, a w cudzym za każdego.
    const { next } = (await match('r1m2')).veto!;
    const mine = await act(captain, 'POST', `${two}/veto`, { step: 0, move: 'Nuke' });
    assert.equal(mine.status, next!.team === 'A' ? 200 : 403);
    assert.equal((await act(captain, 'POST', `${one}/veto`, { step: 0, move: 'Nuke' })).status, 200);
    assert.equal((await act(outsider.cookie, 'POST', `${one}/veto/undo`, { step: 1, keep: 0 })).status, 200);
    assert.equal((await act(outsider.cookie, 'PUT', `${one}/schedule`, { scheduledAt: inDays(1) })).status, 200);
    assert.equal((await act(player.cookie, 'PUT', `${two}/result`, maps('A'))).status, 200);
    assert.equal((await act(outsider.cookie, 'POST', `${two}/reset`)).status, 200);
    assert.equal((await act(outsider.cookie, 'GET', '/history')).status, 200);

    const team = [...squads.keys()][0];
    for (const [method, suffix, body] of [
      ['PUT', `/registrations/${team}/withdrawal`, { withdrawn: true }],
      ['PUT', `/registrations/${team}/players/${player.id}`, { replacementId: outsider.id }],
      ['POST', '/announcements', { text: 'x' }], ['DELETE', `/judges/${player.id}`, undefined],
    ] as const) assert.equal(await code(act(outsider.cookie, method, suffix, body)), '403 NOT_MANAGER', suffix);
    assert.equal((await own('DELETE', `/judges/${outsider.id}`)).status, 200);
    assert.equal(await code(act(outsider.cookie, 'PUT', `${two}/result`, maps('A'))), '403 NOT_JUDGE');
    assert.equal((await call(outsider.cookie, 'GET', `${path}/history`)).status, 403);
  });

  test('współorganizator prowadzi turniej, ale go nie usuwa i nie zmienia listy organizatorów', async () => {
    const owner = await organizer();
    const helper = await user('pomocnik');
    const other = await user('inny');
    const created = await call<Tournament>(owner.cookie, 'POST', '/tournaments', bracket(4));
    const path = `/tournaments/${created.body.slug}`;
    const by = (who: { cookie: string }, method: string, suffix: string, data?: object) =>
      call<Tournament & { error: { code: string } }>(who.cookie, method, path + suffix, data);
    const seat = `/co-organizers/${helper.id}`;

    // Szkic i wyszukiwarka otwierają się dopiero z rolą.
    assert.equal(await code(by(helper, 'GET', '')), '404 NOT_FOUND');
    assert.equal(await code(call(helper.cookie, 'GET', '/people?q=inny')), '403 NOT_ORGANIZER');
    assert.equal(await code(by(owner, 'PUT', `/co-organizers/${owner.id}`)), '400 INVALID_INPUT');
    assert.equal(await code(by(owner, 'PUT', '/co-organizers/999999')), '404 NOT_FOUND');
    await by(owner, 'PUT', `/judges/${helper.id}`);
    await by(owner, 'PUT', seat);
    const { body: draft } = await by(owner, 'PUT', seat);
    assert.deepEqual([draft.coOrganizers.map(({ id }) => id), draft.judges, draft.isOwner], [[helper.id], [], true]);
    const seen = (await by(helper, 'GET', '')).body;
    assert.deepEqual([seen.canManage, seen.canJudge, seen.isOwner], [true, true, false]);
    assert.equal((await call<TournamentSummary[]>(helper.cookie, 'GET', '/tournaments')).body.length, 1);
    assert.equal((await call<TournamentSummary[]>(other.cookie, 'GET', '/tournaments')).body.length, 0);
    assert.equal((await call(helper.cookie, 'GET', '/people?q=inny')).status, 200);
    assert.equal(await code(call(helper.cookie, 'POST', '/tournaments', bracket(4))), '403 NOT_ORGANIZER');

    // Cały turniej prowadzi współorganizator.
    assert.equal((await by(helper, 'PUT', '', bracket(4))).status, 200);
    assert.equal((await by(helper, 'POST', '/publish')).status, 200);
    const squads = new Map<number, Squad>();
    for (const name of ['A1', 'B2', 'C3', 'D4']) {
      const team = await squad(name);
      squads.set(idOf((await by(helper, 'POST', '/teams', { teamId: team.teamId })).body, team), team);
    }
    assert.equal((await by(helper, 'POST', '/invites', { note: 'x' })).body.invites.length, 1);
    const [first] = squads.keys();
    assert.equal((await by(helper, 'PUT', `/registrations/${first}/check-in`, { checkedIn: true })).status, 200);
    assert.equal((await by(helper, 'POST', '/announcements', { text: 'Start' })).status, 201);
    assert.equal(await code(by(helper, 'PUT', `/judges/${owner.id}`)), '400 INVALID_INPUT');
    assert.equal((await by(helper, 'PUT', `/judges/${other.id}`)).status, 200);

    for (const [method, suffix] of [['DELETE', ''], ['PUT', `/co-organizers/${other.id}`], ['DELETE', seat]] as const) {
      assert.equal(await code(by(helper, method, suffix)), '403 NOT_OWNER', method + suffix);
      assert.equal(await code(by(other, method, suffix)), '403 NOT_OWNER', method + suffix);
    }
    assert.equal((await by(helper, 'POST', '/start')).status, 200);

    // Tak jak właściciel rozstrzyga też mecz swojej drużyny.
    const { matches } = (await by(helper, 'GET', '')).body.play[0]!;
    const captain = squads.get(matches[0]!.teamA!)!;
    assert.equal((await by(owner, 'PUT', `/co-organizers/${captain.id}`)).status, 200);
    assert.equal((await by(captain, 'PUT', '/stages/1/matches/r1m1/result', maps('A'))).status, 200);
    const history = await call<{ actor: string; action: string }[]>(helper.cookie, 'GET', `${path}/history`);
    assert.deepEqual(history.body.slice(0, 2).map(({ action }) => action), ['result', 'organizer_add']);

    assert.equal((await by(owner, 'DELETE', seat)).body.coOrganizers.length, 1);
    assert.equal(await code(by(helper, 'PUT', '/stages/1/matches/r1m2/result', maps('A'))), '403 NOT_JUDGE');
    assert.equal(await code(by(helper, 'POST', '/announcements', { text: 'x' })), '403 NOT_MANAGER');
    assert.equal((await call(helper.cookie, 'GET', `${path}/history`)).status, 403);

    // Konto współorganizatora z historią zostaje jako pusty wiersz, więc rola musi zniknąć osobno.
    await by(owner, 'PUT', seat);
    assert.equal((await removeAccount(helper.cookie)).status, 204);
    assert.deepEqual((await by(owner, 'GET', '')).body.coOrganizers.map(({ id }) => id), [captain.id]);
  });

  test('zmiana par: tylko organizator, bez rozpoczętych meczów i ze starej strony', async () => {
    const { act, own, state, match, captains, squads, path } = await running(8, { ...bracket(8), mapPool: ACTIVE_DUTY });
    const judge = await user('sedzia');
    await own('PUT', `/judges/${judge.id}`);
    const arrangement = async () => (await state()).arrangement!;
    const swapped = (order: number[], a: number, b: number) => order.map((team) => (team === a ? b : team === b ? a : team));
    const { teams: from, locked } = await arrangement();
    assert.deepEqual([from.length, locked], [8, []]);
    for (const cookie of ['', judge.cookie]) assert.equal((await act(cookie, 'GET', '')).body.arrangement, null);

    const [one, two, three] = [await match('r1m1'), await match('r1m2'), await match('r1m3')];
    // Veto i termin zmienianego meczu; veto ma zniknąć, termin zostać przy miejscu.
    const { a, b } = await captains('r1m1');
    const { next } = one.veto!;
    assert.equal((await act(next!.team === 'A' ? a : b, 'POST', '/stages/1/matches/r1m1/veto', { step: 0, move: 'Nuke' })).status, 200);
    const time = inDays(1);
    await own('PUT', '/stages/1/matches/r1m1/schedule', { scheduledAt: time });

    const to = swapped(from, one.teamB!, two.teamA!);
    const body = { stage: 1, from, to };
    assert.equal(await code(act(judge.cookie, 'PUT', '/arrangement', body)), '403 NOT_MANAGER');
    assert.equal(await code(own('PUT', '/arrangement', { ...body, to: 'x' })), '400 INVALID_INPUT');
    assert.equal(await code(own('PUT', '/arrangement', { ...body, to: to.with(0, to[1]!) })), '400 INVALID_CONFIG');
    assert.equal(await code(own('PUT', '/arrangement', { ...body, stage: 2 })), '409 PAIRS_OUTDATED');
    const results = await Promise.all([own('PUT', '/arrangement', body), own('PUT', '/arrangement', body)]);
    assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
    const after = await match('r1m1');
    assert.deepEqual([after.teamA, after.teamB, after.veto!.steps.length, after.scheduledAt], [one.teamA, two.teamA, 0, time]);
    assert.deepEqual([(await match('r1m2')).teamA, (await match('r1m2')).teamB], [one.teamB, two.teamB]);
    const [entry] = (await call<{ action: string; details: { note: string } }[]>((await user('organizator')).cookie, 'GET', `${path}/history`)).body;
    assert.equal(entry!.action, 'change_pairs');
    assert.equal(entry!.details.note.split(', ').length, 2);

    // Mecz w toku trzyma swoje drużyny, a reszta nadal się zamienia.
    await own('PUT', '/stages/1/matches/r1m1/result', maps('A'));
    const now = await arrangement();
    assert.deepEqual(now.locked.toSorted(), [after.teamA, after.teamB].toSorted());
    const blocked = await own('PUT', '/arrangement', { stage: 1, from: now.teams, to: swapped(now.teams, after.teamA!, three.teamA!) });
    assert.deepEqual([blocked.status, blocked.body.error.code], [409, 'DEPENDENT_STARTED']);
    assert.match(blocked.body.error.message, /runda 1, mecz 1/);
    assert.equal((await own('PUT', '/arrangement', { stage: 1, from: now.teams, to: swapped(now.teams, one.teamB!, three.teamA!) })).status, 200);

    // Mecz wczytany na serwer też się liczy, choć jeszcze nie ruszył.
    const fresh = await arrangement();
    const loaded = await match('r1m4');
    const { insertId: serverId } = await run(db, `INSERT INTO game_servers (tournament_id, name, address, rcon_password)
      SELECT id, 'S1', '127.0.0.1:27015', 'x' FROM tournaments`);
    await run(db, `INSERT INTO server_matches (stage_id, match_key, team_a, team_b, server_id, token_hash, phase, maps)
      SELECT id, 'r1m4', ?, ?, ?, ?, 'loaded', '[]' FROM stages`, [loaded.teamA, loaded.teamB, serverId, Buffer.alloc(32)]);
    assert.ok((await arrangement()).locked.includes(loaded.teamA!));
    assert.equal(await code(own('PUT', '/arrangement', { stage: 1, from: fresh.teams, to: swapped(fresh.teams, loaded.teamA!, one.teamB!) })), '409 GAME_LOADED');
    assert.equal(squads.size, 8);
  });

  test('zmiana par: grupy tak, Swiss nie', async () => {
    const groups = await running(8, settings({ stages: [{ format: 'groups', bestOf: 1, groups: 2, advance: 2 }, bracket(4).stages[0]!] }));
    const { teams: from } = (await groups.state()).arrangement!;
    const to = [from[1]!, from[0]!, ...from.slice(2)];
    const { play } = (await groups.own('PUT', '/arrangement', { stage: 1, from, to })).body;
    assert.deepEqual([from[0], from[1]].map((team) => play[0]!.standings.find((row) => row.team === team)!.group), [2, 1]);
    for (const table of ['tournaments', 'teams', 'sessions', 'users']) await run(db, `DELETE FROM ${table}`);
    const swiss = await running(8, swissOnly);
    assert.equal((await swiss.state()).arrangement, null);
    assert.equal(await code(swiss.own('PUT', '/arrangement', { stage: 1, from, to })), '409 NOT_ARRANGEABLE');
  });

  test('współorganizatorów może być najwyżej pięciu', async () => {
    const { owner, path } = await published();
    const add = async (nick: string) => call(owner.cookie, 'PUT', `${path}/co-organizers/${(await user(nick)).id}`);
    for (const nick of ['p1', 'p2', 'p3', 'p4', 'p5']) assert.equal((await add(nick)).status, 200);
    assert.equal(await code(add('p6')), '409 TOO_MANY_ORGANIZERS');
    assert.equal((await add('p5')).status, 200);
  });

  test('awaryjna zmiana składu działa po starcie, a historia nie przechowuje nicku', async () => {
    const { own, squads } = await running(4, bracket(4));
    const [[id, team], [, rival]] = [...squads] as [[number, Squad], [number, Squad]];
    const change = (out: number, into: number) => own('PUT', `/registrations/${id}/players/${out}`, { replacementId: into });
    const roster = async () => (await own('GET', '')).body.registrations.find((entry) => entry.id === id)!.players;
    const fresh = await user('Ratownik');
    assert.equal(await code(change(team.ids[1]!, rival.ids[1]!)), '409 PLAYER_TAKEN');
    assert.equal(await code(change(team.ids[1]!, team.ids[2]!)), '400 INVALID_INPUT');
    assert.equal(await code(change(rival.ids[1]!, fresh.id)), '404 NOT_IN_ROSTER');
    assert.equal(await code(change(team.ids[1]!, 999999)), '404 NOT_FOUND');
    assert.equal((await change(team.ids[1]!, fresh.id)).status, 200);
    assert.equal(await code(change(team.ids[1]!, fresh.id)), '404 NOT_IN_ROSTER');
    assert.deepEqual([(await roster()).length, (await roster()).some((player) => player.id === fresh.id)], [5, true]);
    // Drużyna na stronie zostaje bez zmian.
    assert.equal((await rows(db, 'SELECT user_id FROM team_members WHERE user_id = ?', [fresh.id])).length, 0);

    // Rezerwowy i gracz zamieniają się rolami.
    await run(db, "UPDATE registration_players SET role = 'substitute' WHERE user_id = ?", [fresh.id]);
    assert.equal((await change(team.ids[2]!, fresh.id)).status, 200);
    const roles = new Map((await roster()).map((player) => [player.id, player.role]));
    assert.deepEqual([roles.get(fresh.id), roles.get(team.ids[2]!)], ['player', 'substitute']);

    const entry = async () => ((await own('GET', '/history')).body as unknown as { action: string; details: { players: string[] } }[])[0]!;
    assert.equal((await entry()).action, 'roster_change');
    assert.equal((await entry()).details.players[1], 'Ratownik');
    assert.equal((await removeAccount(fresh.cookie)).status, 204);
    assert.equal((await entry()).details.players[1], 'Usunięty gracz');
    assert.ok(!JSON.stringify(await rows(db, 'SELECT * FROM audit_log')).includes('Ratownik'));
  });

  test('ogłoszenia: dodaje i usuwa organizator, widzą wszyscy', async () => {
    const { owner, path } = await published();
    const post = (text: unknown) => call<Tournament>(owner.cookie, 'POST', `${path}/announcements`, { text });
    assert.equal((await post('')).status, 400);
    assert.equal((await post('x'.repeat(1001))).status, 400);
    assert.equal((await post('Start o 18:00')).status, 201);
    await post('Zmiana: start o 19:00\n<b>Uwaga</b>');
    const seen = (await call<Tournament>('', 'GET', path)).body.announcements;
    assert.deepEqual(seen.map((entry) => entry.text), ['Zmiana: start o 19:00\n<b>Uwaga</b>', 'Start o 18:00']);
    assert.equal((await call(owner.cookie, 'DELETE', `${path}/announcements/${seen[0]!.id}`)).status, 200);
    assert.equal((await call<Tournament>('', 'GET', path)).body.announcements.length, 1);
    for (let i = 0; i < 19; i++) await post(`nr ${i}`);
    assert.equal(await code(post('o jedno za dużo') as never), '409 TOO_MANY_ANNOUNCEMENTS');
  });

  test('przyjęte drużyny dostają kolejne numery rozstawienia', async () => {
    const { owner, path } = await published();
    for (const name of ['Alfa', 'Beta', 'Gama']) {
      const team = await squad(name);
      const id = idOf((await register(path, team)).body, team);
      await call(owner.cookie, 'PUT', `${path}/registrations/${id}/status`, { status: 'accepted' });
    }
    assert.deepEqual(await rows(db, 'SELECT seed FROM registrations ORDER BY id'), [{ seed: 1 }, { seed: 2 }, { seed: 3 }]);
  });
});
