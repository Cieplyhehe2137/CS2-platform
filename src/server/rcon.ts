import { lookup } from 'node:dns/promises';
import { once } from 'node:events';
import { BlockList, connect, isIPv4 } from 'node:net';
import type { Socket } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { HttpError } from './http.ts';

const TIMEOUT_MS = 5_000;
const ATTEMPTS = 6;
const RETRY_MS = 150;
const DEFAULT_PORT = 27015;
const MAX_RESPONSE = 256 * 1024;

const AUTH = 3;
const AUTH_RESPONSE = 2;
const COMMAND = 2;
const RESPONSE = 0;

const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) PRIVATE.addSubnet(net, prefix);

const unreachable = () => new HttpError(502, 'SERVER_UNREACHABLE',
  'Serwer CS2 nie odpowiada. Sprawdź, czy działa i czy ma włączoną zdalną konsolę.');

export interface RconTarget {
  address: string;
  password: string;
  /** Adresy lokalne i prywatne; tylko do pracy na własnym komputerze. */
  allowPrivate: boolean;
}

export interface Rcon {
  /** Wysyła jedną komendę i zwraca to, co wypisał serwer. */
  exec: (command: string) => Promise<string>;
}

/** Zdalna konsola gry (Source RCON). Połączenie zamyka się razem z `work`. */
export async function withRcon<T>(target: RconTarget, work: (rcon: Rcon) => Promise<T>): Promise<T> {
  const [host = '', port] = target.address.split(':');
  const found = isIPv4(host) ? host : (await lookup(host, 4).catch(() => { throw unreachable(); })).address;
  // Łączymy się ze sprawdzonym IP, a nie z nazwą. Inaczej strona sięgałaby do sieci, w której stoi.
  if (!target.allowPrivate && PRIVATE.check(found)) {
    throw new HttpError(400, 'PRIVATE_ADDRESS', 'Podaj publiczny adres serwera.');
  }
  const socket = await dial(found, Number(port ?? DEFAULT_PORT));
  try {
    const console = open(socket);
    await console.login(target.password);
    return await work(console);
  } finally {
    socket.destroy();
  }
}

/** Gra przyjmuje połączenia po jednym na klatkę, a resztę odrzuca, więc odmowa nie musi znaczyć, że nie działa. */
async function dial(host: string, port: number): Promise<Socket> {
  for (let attempt = 1; ; attempt++) {
    const socket = connect({ host, port });
    try {
      await once(socket, 'connect', { signal: AbortSignal.timeout(TIMEOUT_MS) });
      return socket;
    } catch (error) {
      // Przerwane połączenie może jeszcze zgłosić błąd, na który nikt już nie czeka.
      socket.on('error', () => {});
      socket.destroy();
      if (attempt === ATTEMPTS || (error as { code?: string }).code !== 'ECONNREFUSED') throw unreachable();
      await sleep(Math.random() * RETRY_MS * attempt);
    }
  }
}

function open(socket: Socket) {
  let buffer = Buffer.alloc(0);
  let nextId = 1;
  let pending: { onPacket: (id: number, type: number, body: string) => void; fail: (error: Error) => void } | null = null;
  let closed = false;

  const fail = () => {
    closed = true;
    pending?.fail(unreachable());
  };
  socket.setNoDelay(true);
  socket.on('error', fail);
  socket.on('close', fail);
  socket.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const size = buffer.readInt32LE(0);
      if (size < 10 || size > MAX_RESPONSE) return void socket.destroy();
      if (buffer.length < size + 4) return;
      const packet = buffer.subarray(4, size + 4);
      buffer = buffer.subarray(size + 4);
      pending?.onPacket(packet.readInt32LE(0), packet.readInt32LE(4), packet.toString('utf8', 8, size - 2));
    }
  });

  const send = (id: number, type: number, body: string) => {
    const text = Buffer.from(`${body}\0\0`);
    const head = Buffer.alloc(12);
    head.writeInt32LE(text.length + 8, 0);
    head.writeInt32LE(id, 4);
    head.writeInt32LE(type, 8);
    socket.write(Buffer.concat([head, text]));
  };

  const request = <T>(start: () => void, onPacket: (done: (value: T) => void, fail: (error: Error) => void) => NonNullable<typeof pending>['onPacket']) =>
    new Promise<T>((resolve, reject) => {
      if (closed) return reject(unreachable());
      const timer = setTimeout(() => finish(() => reject(unreachable())), TIMEOUT_MS);
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        pending = null;
        settle();
      };
      const refuse = (error: Error) => finish(() => reject(error));
      pending = { onPacket: onPacket((value) => finish(() => resolve(value)), refuse), fail: refuse };
      start();
    });

  return {
    login: (password: string) => request<void>(() => send(nextId++, AUTH, password), (done, refuse) => (id, type) => {
      if (type !== AUTH_RESPONSE) return;
      if (id === -1) refuse(new HttpError(400, 'WRONG_RCON_PASSWORD', 'Serwer CS2 odrzucił hasło zdalnej konsoli.'));
      else done();
    }),
    exec: (command: string) => {
      const mark = `koniec-${nextId}`;
      let text = '';
      return request<string>(() => {
        send(nextId++, COMMAND, command);
        // Długa odpowiedź przychodzi w kawałkach bez znaku końca, a CS2 podpisuje kawałki
        // numerem ostatniej komendy. Dlatego koniec poznajemy po własnym znaczniku.
        send(nextId++, COMMAND, `echo ${mark}`);
      }, (done) => (_id, type, body) => {
        if (type !== RESPONSE) return;
        text += body;
        if (text.trimEnd().endsWith(mark)) done(text.trimEnd().slice(0, -mark.length).trim());
        else if (text.length > MAX_RESPONSE) socket.destroy();
      });
    },
  };
}
