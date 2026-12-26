import { migrate } from './db.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('Ustaw DATABASE_URL');
const applied = await migrate(url);
console.log(applied.length ? `Wykonano: ${applied.join(', ')}` : 'Baza jest aktualna');
