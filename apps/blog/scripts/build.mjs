import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function resolveBin(pkgName, binName = pkgName) {
  const pkgDir = resolve(rootDir, 'node_modules', pkgName);
  const pkg = JSON.parse(readFileSync(resolve(pkgDir, 'package.json'), 'utf8'));
  const rel = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.[binName];
  if (!rel) throw new Error(`Binary "${binName}" not found in ${pkgName}`);
  return resolve(pkgDir, rel);
}

const astroBin = resolveBin('astro');
const pagefindBin = resolveBin('pagefind');
const astroArgs = process.argv.slice(2).filter((arg) => arg !== '--');

function runNode(scriptPath, args) {
  const res = spawnSync(process.execPath, [scriptPath, ...args], { stdio: 'inherit', cwd: rootDir });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

console.log('[blog] Building Astro static output...');
runNode(astroBin, ['build', ...astroArgs]);

console.log('[blog] Indexing static output with Pagefind...');
runNode(pagefindBin, ['--site', 'dist']);
