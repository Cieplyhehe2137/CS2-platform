import { createDb, rows, run } from './db.ts';

/** `npm run organizer -- <SteamID64>`: daje uprawnienia organizatora istniejącemu kontu. */
const url = process.env.DATABASE_URL;
const steamId = process.argv[2] ?? '';
if (!url) throw new Error('Ustaw DATABASE_URL');
if (!/^\d{17}$/.test(steamId)) throw new Error('Podaj SteamID64 (17 cyfr), np. npm run organizer -- 76561198000000000');

const db = createDb(url);
try {
  await run(db, 'UPDATE users SET is_organizer = TRUE WHERE steam_id = ?', [steamId]);
  const [user] = await rows<{ nick: string }>(db, 'SELECT nick FROM users WHERE steam_id = ?', [steamId]);
  if (user) console.log(`${user.nick} jest teraz organizatorem`);
  else {
    console.error('Nie ma takiego konta. Ta osoba musi się najpierw raz zalogować na stronie.');
    process.exitCode = 1;
  }
} finally {
  await db.end();
}
