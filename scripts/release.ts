import { execFileSync } from 'node:child_process';
import { globSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import { build, loadEnv } from 'vite';

/** `npm run release`: buduje stronę i pakuje wszystko, co trzeba wgrać na serwer. Tylko z zacommitowanego kodu. */
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();

if (git('status', '--porcelain')) throw new Error('Masz niezapisane zmiany. Zacommituj je, żeby było wiadomo, co jest na serwerze.');
const env = loadEnv('production', '.', 'VITE_OPERATOR_');
const missing = ['NAME', 'EMAIL', 'HOSTING', 'BACKUPS'].map((name) => `VITE_OPERATOR_${name}`).filter((name) => !env[name]);

await build({ logLevel: 'warn' });

const out = `dist/do-trzynastu-${git('rev-parse', '--short', 'HEAD')}.zip`;
// `--prefix` dotyczy plików podanych po nim, a pusty na końcu kodu z repozytorium.
const web = globSync('dist/web/**/*').map((path) => path.replaceAll('\\', '/')).filter((path) => statSync(path).isFile());
git('archive', '--format=zip', `--output=${out}`,
  ...web.flatMap((path) => [`--prefix=${dirname(path)}/`, `--add-file=${path}`]), '--prefix=',
  'HEAD', 'src', 'migrations', 'package.json', 'package-lock.json');

console.log(`Gotowe: ${out} (${Math.ceil(statSync(out).size / 1024)} kB)`);
if (missing.length > 0) {
  console.log(`\nUWAGA: polityka prywatności ma luki. Przed publicznym startem uzupełnij w .env: ${missing.join(', ')}`);
}
