import { createApi } from './api.ts';
import { backupDir, dailyBackup, databaseFile } from './backup.ts';
import { openStats } from './stats.ts';

const stats = openStats(databaseFile);
const inCompose = process.env.BEHIND_CADDY === '1';
const server = createApi(stats, {
  ROBOT_SIGNING_SECRET: process.env.ROBOT_SIGNING_SECRET,
  ROBOT_CONTROL_PASSPHRASE: process.env.ROBOT_CONTROL_PASSPHRASE,
  ROBOT_WEBRTC_URL: process.env.ROBOT_WEBRTC_URL,
}, inCompose);

let running: Promise<void> | undefined;
function scheduleBackup() {
  running ??= dailyBackup(stats.db, backupDir)
    .catch(error => console.error('Daily backup failed', error))
    .finally(() => { running = undefined; });
}
const timer = setInterval(scheduleBackup, 5 * 60_000);
server.listen(3000, inCompose ? '0.0.0.0' : '127.0.0.1', () => {
  console.log('XC.WIKI API listening on port 3000');
  scheduleBackup();
});

function shutdown() {
  clearInterval(timer);
  server.close(async () => {
    await running;
    stats.db.close();
  });
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
