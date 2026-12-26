import { createDb, rows, run } from './db.ts';

/**
 * `npm run organizer -- <SteamID64>` i `npm run admin -- <SteamID64>`: daje rolę istniejącemu kontu.
 * Administrator jest też organizatorem.
 */
const url = process.env.DATABASE_URL;
const [role = '', steamId = ''] = process.argv.slice(2);
if (!url) throw new Error('Ustaw DATABASE_URL');
if (role !== 'organizer' && role !== 'admin') throw new Error('Rola to organizer albo admin');
if (!/^\d{17}$/.test(steamId)) throw new Error(`Podaj SteamID64 (17 cyfr), np. npm run ${role} -- 76561198000000000`);

const db = createDb(url);
try {
  await run(db, 'UPDATE users SET is_organizer = TRUE, is_admin = is_admin OR ? WHERE steam_id = ?', [role === 'admin', steamId]);
  const [user] = await rows<{ nick: string }>(db, 'SELECT nick FROM users WHERE steam_id = ?', [steamId]);
  if (user) console.log(`${user.nick} jest teraz ${role === 'admin' ? 'administratorem' : 'organizatorem'}`);
  else {
    console.error('Nie ma takiego konta. Ta osoba musi się najpierw raz zalogować na stronie.');
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
