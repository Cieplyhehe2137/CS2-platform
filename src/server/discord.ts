import type { Config } from './config.ts';
import { rows, run } from './db.ts';
import type { Db } from './db.ts';
import { plain } from './notify.ts';

const TIMEOUT_MS = 10_000;
const MAX_LENGTH = 1900;
/** Discord przyjmuje kilka wiadomości na sekundę na webhook; reszta poczeka na następną turę. */
const MESSAGES_PER_TURN = 3;

/** Tylko adres webhooka Discorda, żeby serwer nie wysyłał żądań w żadne inne miejsce. */
export const isWebhook = (url: string) => url.length <= 250
  && /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,25}\/[\w-]{20,150}$/.test(url);

/** Kod odpowiedzi albo 0, gdy Discord nie odpowiada. Adresu nigdy nie logujemy. */
export async function sendToDiscord(url: string, content: string, fetchFn: typeof fetch): Promise<number> {
  try {
    const response = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // Bez wzmianek, żeby nazwa drużyny nie zawołała całego serwera, i bez podglądów linków.
      body: JSON.stringify({ content, allowed_mentions: { parse: [] }, flags: 4 }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}

interface Waiting { id: number; body: string; tournamentId: number; slug: string; name: string; url: string | null; hidden: number }

/** Wysyła kolejkę: linie jednego turnieju łączy w jak najmniej wiadomości. */
export async function flushDiscord(db: Db, config: Config, fetchFn: typeof fetch): Promise<void> {
  // Po dniu bez połączenia te wiadomości są już nieaktualne.
  await run(db, 'DELETE FROM discord_outbox WHERE created_at < UTC_TIMESTAMP() - INTERVAL 1 DAY');
  const waiting = await rows<Waiting>(db, `
    SELECT o.id, o.body, t.id AS tournamentId, t.slug, t.name, t.discord_webhook AS url, t.hidden_reason IS NOT NULL AS hidden
    FROM discord_outbox o JOIN tournaments t ON t.id = o.tournament_id ORDER BY o.id LIMIT 1000`);
  const drop = (ids: number[]) => run(db, `DELETE FROM discord_outbox WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);

  for (const queue of Map.groupBy(waiting, ({ tournamentId }) => tournamentId).values()) {
    const { tournamentId, slug, name, url, hidden } = queue[0]!;
    if (!url || hidden === 1) {
      await drop(queue.map(({ id }) => id));
      continue;
    }
    const head = `**${plain(name)}** · ${config.origin}/turnieje/${slug}`;
    for (let sent = 0; sent < MESSAGES_PER_TURN && queue.length > 0; sent++) {
      let content = head;
      let count = 0;
      while (count < queue.length && (count === 0 || content.length + queue[count]!.body.length < MAX_LENGTH)) {
        content += `\n${queue[count++]!.body}`;
      }
      const status = await sendToDiscord(url, content.slice(0, 2000), fetchFn);
      // Za dużo wiadomości albo awaria Discorda: zostają w kolejce.
      if (status === 0 || status === 429 || status >= 500) break;
      if ([401, 403, 404].includes(status)) {
        // Webhook usunięty na Discordzie; organizator zobaczy w panelu, że kanał jest odłączony.
        await run(db, 'UPDATE tournaments SET discord_webhook = NULL WHERE id = ? AND discord_webhook = ?', [tournamentId, url]);
        await drop(queue.map(({ id }) => id));
        break;
      }
      if (status >= 400) console.error(`Discord odrzucił wiadomość turnieju ${tournamentId}: HTTP ${status}`);
      await drop(queue.splice(0, count).map(({ id }) => id));
    }
  }
}
