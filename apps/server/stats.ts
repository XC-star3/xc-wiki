import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openStats(path: string) {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS stats (
      slug TEXT PRIMARY KEY,
      views INTEGER NOT NULL,
      likes INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    ) STRICT;
  `);
  const select = db.prepare('SELECT * FROM stats WHERE slug = ?');
  const update = db.prepare(`
    INSERT INTO stats (slug, views, likes, updatedAt) VALUES (?, ?, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      views = views + excluded.views,
      likes = likes + excluded.likes,
      updatedAt = excluded.updatedAt
    RETURNING *
  `);
  return {
    db,
    read(slug: string) {
      return select.get(slug) ?? { slug, views: 0, likes: 0, updatedAt: Date.now() };
    },
    increment(slug: string, action: 'view' | 'like') {
      return update.get(slug, Number(action === 'view'), Number(action === 'like'), Date.now());
    },
  };
}
