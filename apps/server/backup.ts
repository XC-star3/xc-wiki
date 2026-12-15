import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

export const databaseFile = join(process.env.DATA_DIR || '.data', 'stats.sqlite');
export const backupDir = process.env.BACKUP_DIR || '.data/backups';

// Publish snapshots only after SQLite has finished writing and verified them.
export async function snapshot(db: DatabaseSync, destination: string) {
  const temp = destination + '.partial';
  try {
    await backup(db, temp);
    const check = new DatabaseSync(temp, { readOnly: true });
    try {
      if (check.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') throw new Error('Invalid SQLite backup');
      check.prepare('SELECT slug, views, likes, updatedAt FROM stats LIMIT 1').get();
    } finally {
      check.close();
    }
    renameSync(temp, destination);
  } finally {
    for (const suffix of ['', '-shm', '-wal']) rmSync(temp + suffix, { force: true });
  }
}

export async function dailyBackup(db: DatabaseSync, dir: string, now = Date.now()) {
  mkdirSync(dir, { recursive: true });
  // Day boundary at 03:00 in China (19:00 UTC). Catch up after container restarts.
  const date = new Date(now + 5 * 3600_000).toISOString().slice(0, 10);
  const target = join(dir, `daily-${date}.sqlite`);
  if (!existsSync(target)) await snapshot(db, target);
  const daily = readdirSync(dir).filter(name => /^daily-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort();
  for (const name of daily.slice(0, -7)) rmSync(join(dir, name));
}
