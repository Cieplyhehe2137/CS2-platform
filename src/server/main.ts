import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db.ts';
import { startReminders } from './reminders.ts';

const config = loadConfig(process.env);
const db = createDb(config.databaseUrl);
createApp(db, config).listen(config.port, (error) => {
  if (error) throw error;
  startReminders(db, config);
  console.log(`API działa na porcie ${config.port}, strona pod ${config.origin}`);
});
