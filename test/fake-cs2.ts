import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';

/** Udaje serwer CS2 z MatchZy: zdalna konsola, która jak prawdziwa podpisuje odpowiedzi numerem ostatniej komendy. */
export async function fakeCs2(password: string) {
  const state = { matchId: 0, source: '', gamestate: 'none', paused: false, round: 0, plugin: true, stuck: false };
  const commands: string[] = [];
  const hooks: { load: (url: string, header: string, token: string) => Promise<number | null> } = { load: async () => null };

  async function execute(command: string): Promise<string> {
    if (command.startsWith('echo ')) return `${command.slice(5)}\n`;
    if (command === 'get5_status') {
      if (!state.plugin) return "Unknown command 'get5_status'!\n";
      return JSON.stringify({ gamestate: state.gamestate, paused: state.paused, round_number: state.round, ...(state.matchId && { matchid: state.matchId, loaded_config_file: state.source }) });
    }
    commands.push(command);
    if (state.stuck) return '[MatchZy] You cannot use this command during halftime.';
    const load = /^matchzy_loadmatch_url "(.+)" "(.+)" "(.+)"$/.exec(command);
    if (load) {
      const id = await hooks.load(load[1]!, load[2]!, load[3]!);
      if (id) Object.assign(state, { matchId: id, source: load[1]!, gamestate: 'warmup', paused: false });
    }
    if (command === 'css_start') state.gamestate = 'live';
    if (command === 'css_forcepause') state.paused = true;
    if (command === 'css_forceunpause') state.paused = false;
    if (command === 'css_endmatch') Object.assign(state, { matchId: 0, gamestate: 'none' });
    if (command.startsWith('css_restore ')) Object.assign(state, { paused: true, round: Number(command.slice(12)) });
    return '';
  }

  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    let queue = Promise.resolve();
    let lastId = 0;
    const send = (id: number, type: number, body: string) => {
      const text = Buffer.from(`${body}\0\0`);
      const head = Buffer.alloc(12);
      [text.length + 8, id, type].forEach((value, index) => head.writeInt32LE(value, index * 4));
      socket.write(Buffer.concat([head, text]));
    };
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4 && buffer.length >= buffer.readInt32LE(0) + 4) {
        const size = buffer.readInt32LE(0);
        const [id, type, body] = [buffer.readInt32LE(4), buffer.readInt32LE(8), buffer.toString('utf8', 12, size + 2)];
        buffer = buffer.subarray(size + 4);
        if (type === 3) send(body === password ? id : -1, 2, '');
        else {
          lastId = id;
          queue = queue.then(async () => { send(lastId, 0, await execute(body)); });
        }
      }
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  return { state, commands, hooks, address: `127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
}
