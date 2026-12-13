import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const args = process.argv.slice(2).filter(arg => arg !== '--');
assert(args.length === 1, 'Usage: pnpm update:robostudio -- <release-artifacts>');
const source = resolve(process.env.INIT_CWD || root, args[0]);
const vendor = join(root, 'vendor/robostudio');
const manifest = join(root, 'apps/blog/package.json');
const workspace = join(root, 'pnpm-workspace.yaml');
const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
const sums = readFileSync(join(source, 'SHA256SUMS'), 'utf8');
const lines = sums.trim().split(/\r?\n/);
assert.equal(lines.length, 2, 'Expected exactly Core and Studio');
const changes = new Map();
const previous = new Set();
let version;
for (const name of ['core', 'studio']) {
  const id = `@xc-robostudio/${name}`;
  const line = lines.find(entry => entry.includes(`  xc-robostudio-${name}-`));
  const match = line?.match(/^([a-f0-9]{64})  (xc-robostudio-(?:core|studio)-(\d+\.\d+\.\d+)\.tgz)$/);
  assert(match, `Missing or malformed checksum for ${id}`);
  const [, digest, file, release] = match;
  version ??= release;
  assert.equal(release, version, 'Core and Studio versions must match');
  const archive = join(source, file);
  const bytes = readFileSync(archive);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), digest, `Checksum mismatch for ${file}`);
  const info = JSON.parse(execFileSync('tar', ['-xOf', archive, 'package/package.json'], { encoding: 'utf8' }));
  assert.equal(info.name, id);
  assert.equal(info.version, version);
  if (name === 'studio') assert.equal(info.dependencies['@xc-robostudio/core'], version);
  const old = pkg.dependencies[id]?.match(/^file:\.\.\/\.\.\/vendor\/robostudio\/(xc-robostudio-(?:core|studio)-\d+\.\d+\.\d+\.tgz)$/);
  if (old && old[1] !== file) previous.add(join(vendor, old[1]));
  changes.set(join(vendor, file), bytes);
  pkg.dependencies[id] = `file:../../vendor/robostudio/${file}`;
}
const cli = process.env.npm_execpath;
assert(cli, 'Use pnpm update:robostudio');
const config = readFileSync(workspace, 'utf8');
const override = /("@xc-robostudio\/core": "file:vendor\/robostudio\/xc-robostudio-core-)\d+\.\d+\.\d+\.tgz"/;
assert(override.test(config), 'Missing workspace override for Core');
changes.set(workspace, config.replace(override, (_, prefix) => `${prefix}${version}.tgz"`));
changes.set(manifest, `${JSON.stringify(pkg, null, 2)}\n`);
changes.set(join(vendor, 'SHA256SUMS'), sums);
const backup = new Map([...changes.keys(), join(root, 'pnpm-lock.yaml')].map(path =>
  [path, existsSync(path) ? readFileSync(path) : null]));
mkdirSync(vendor, { recursive: true });
try {
  for (const [path, contents] of changes) writeFileSync(path, contents);
  const native = !/\.[cm]?js$/i.test(cli);
  execFileSync(native ? cli : process.execPath, [...(native ? [] : [cli]), 'install', '--no-frozen-lockfile'], {
    cwd: root, stdio: 'inherit',
  });
} catch (error) {
  for (const [path, original] of backup) {
    if (original !== null) writeFileSync(path, original);
    else if (existsSync(path)) unlinkSync(path);
  }
  throw error;
}
for (const path of previous) if (existsSync(path)) unlinkSync(path);
console.log(`XC-RoboStudio ${version} installed and locked.`);
