import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDb } from './db.ts';

const config = loadConfig(process.env);
createApp(createDb(config.databaseUrl), config).listen(config.port, (error) => {
  if (error) throw error;
  console.log(`API działa na porcie ${config.port}, strona pod ${config.origin}`);
});
