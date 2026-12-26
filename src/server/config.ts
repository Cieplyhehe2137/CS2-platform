export interface Config {
  /** Publiczny adres strony, bez ukośnika na końcu. */
  origin: string;
  port: number;
  databaseUrl: string;
  steamApiKey: string | null;
  devLogin: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const { APP_URL, DATABASE_URL } = env;
  if (!APP_URL || !DATABASE_URL) throw new Error('Ustaw APP_URL i DATABASE_URL (wzór: .env.example)');
  const url = new URL(APP_URL);
  const devLogin = env.DEV_LOGIN === '1';
  // Logowanie testowe wpuszcza każdego jako każdego, więc poza localhostem nie może ruszyć.
  if (devLogin && (env.NODE_ENV === 'production' || url.hostname !== 'localhost')) {
    throw new Error('DEV_LOGIN działa tylko lokalnie, z APP_URL na localhost');
  }
  return {
    origin: url.origin,
    port: Number(env.PORT ?? 3001),
    databaseUrl: DATABASE_URL,
    steamApiKey: env.STEAM_API_KEY || null,
    devLogin,
  };
}
