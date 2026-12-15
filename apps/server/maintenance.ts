import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupDir, databaseFile, snapshot } from './backup.ts';

const [command, name] = process.argv.slice(2);
mkdirSync(backupDir, { recursive: true });
mkdirSync(dirname(databaseFile), { recursive: true });

async function saveCurrent() {
  const source = new DatabaseSync(databaseFile, { readOnly: true });
  const dest = join(backupDir, `manual-${Date.now()}.sqlite`);
  try {
    await snapshot(source, dest);
    console.log(dest);
  } finally {
    source.close();
  }
}

if (command === 'backup') {
  await saveCurrent();
} else if (command === 'restore' && /^[\w-]+\.sqlite$/.test(name ?? '')) {
  const source = new DatabaseSync(join(backupDir, name), { readOnly: true });
  try {
    if (existsSync(databaseFile)) {
      await saveCurrent();
      // A stopped service may still have a WAL after an unclean shutdown.
      const current = new DatabaseSync(databaseFile);
      try {
        if (current.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy) throw new Error('Database busy');
      } finally {
        current.close();
      }
    }
    if (existsSync(databaseFile + '-wal') || existsSync(databaseFile + '-shm')) {
      throw new Error('Stop the API before restoring the database');
    }
    await snapshot(source, databaseFile);
    console.log('Restored', name);
  } finally {
    source.close();
  }
} else {
  throw new Error('Usage: node maintenance.ts backup | restore <snapshot.sqlite>');
}
