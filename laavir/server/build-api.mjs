// אורז כל קובץ ב-api/ (חוץ מ-_lib) לקובץ JS אחד שהשרת טוען, במקום הפונקציות של Vercel.
import { build } from 'esbuild';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url))
const apiDir = join(root, 'api');

function routes(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('_')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...routes(full));
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

const entries = routes(apiDir);
await build({
  entryPoints: Object.fromEntries(entries.map((f) => [relative(apiDir, f).replace(/\\/g, '/').replace(/\.ts$/, ''), f])),
  outdir: join(root, 'dist-api'),
  outExtension: { '.js': '.cjs' },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  logLevel: 'warning',
});
console.log(`api: ${entries.length} routes built`);
