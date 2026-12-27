import { readFile } from 'node:fs/promises';
import type { RequestHandler } from 'express';
import type { TournamentSummary } from '../shared/tournament.ts';
import type { Db } from './db.ts';
import { rows } from './db.ts';
import { SELECT_TOURNAMENT, summary } from './tournament-access.ts';
import type { TournamentRow } from './tournament-access.ts';

const SITE = 'Do Trzynastu';
// Podgląd linku powstaje na serwerze, więc strefa musi być stała.
const START = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Warsaw' });

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function describe(tournament: TournamentSummary): string {
  const status = tournament.status === 'finished' ? 'Turniej zakończony'
    : tournament.status === 'running' ? 'Turniej trwa'
      : tournament.inviteOnly ? 'Tylko na zaproszenie'
        : tournament.registrationOpen ? 'Zapisy otwarte' : 'Zapisy zamknięte';
  return `${status} · ${tournament.acceptedTeams}/${tournament.maxTeams} drużyn · start ${START.format(new Date(tournament.startsAt))}`;
}

/** Podmienia tytuł w index.html, żeby link do turnieju miał podgląd np. na Discordzie. */
export function withPreview(html: string, tournament: TournamentSummary, origin: string): string {
  const title = escapeHtml(tournament.name);
  const description = escapeHtml(describe(tournament));
  const tags = [
    `<title>${title} - ${SITE}</title>`,
    `<meta name="description" content="${description}" />`,
    '<meta property="og:type" content="website" />',
    `<meta property="og:site_name" content="${SITE}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:url" content="${escapeHtml(`${origin}/turnieje/${tournament.slug}`)}" />`,
    // Z obrazkiem Discord pokazuje dużą kartę zamiast małej.
    ...(tournament.imageUrl ? [
      `<meta property="og:image" content="${escapeHtml(origin + tournament.imageUrl)}" />`,
      '<meta name="twitter:card" content="summary_large_image" />',
    ] : []),
  ].join('\n    ');
  // Funkcja zamiast tekstu: nazwa turnieju może zawierać `$&`.
  return html.replace(/<title>.*?<\/title>/, () => tags);
}

export function tournamentPage(db: Db, indexPath: string, origin: string): RequestHandler {
  return async (req, res) => {
    const html = await readFile(indexPath, 'utf8');
    const { slug } = req.params;
    const [row] = typeof slug === 'string' && /^[a-z0-9-]{1,60}$/.test(slug)
      ? await rows<TournamentRow>(db, `${SELECT_TOURNAMENT} WHERE t.slug = ? AND t.status <> 'draft' AND t.hidden_reason IS NULL`, [slug]) : [];
    // Szkic i brak turnieju wyglądają tak samo; właścicielowi szkic i tak pokaże strona.
    res.set('Cache-Control', 'no-cache').type('html').send(row ? withPreview(html, summary(row), origin) : html);
  };
}
