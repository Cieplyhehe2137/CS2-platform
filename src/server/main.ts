import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db.ts';
import { startReminders } from './reminders.ts';

// Plesk uruchamia ten plik wprost, bez `npm start`. Zmienne ustawione w panelu mają pierwszeństwo.
const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config = loadConfig(process.env);
const db = createDb(config.databaseUrl);
createApp(db, config).listen(config.port, (error) => {
  if (error) throw error;
  startReminders(db, config);
  console.log(`API działa na porcie ${config.port}, strona pod ${config.origin}`);
});
