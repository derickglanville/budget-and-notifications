import crypto from 'node:crypto';
import path from 'node:path';
import { getDb } from '../server/db.mjs';
import { loadLocalEnv, sendAdminBillDueReminder } from '../server/notifications.mjs';

// Ensure relative paths resolve from project root even when launched by Windows Task Scheduler
const projectRoot = path.resolve(import.meta.dirname, '..');
process.chdir(projectRoot);
loadLocalEnv();

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');
const dateFlag = args.find((a) => a.startsWith('--date='));
const targetDate = dateFlag ? dateFlag.split('=')[1] : null;

const startedAt = new Date().toISOString();
const result = await sendAdminBillDueReminder({ dryRun, force, targetDate });
const finishedAt = new Date().toISOString();

const db = getDb();
db.prepare(`
  INSERT INTO job_runs (id, job_name, status, source_signature, record_count, message, started_at, finished_at)
  VALUES (?, 'admin-bill-due-email', ?, ?, ?, ?, ?, ?)
`).run(
  crypto.randomUUID(),
  result.status === 'failed' ? 'failed' : 'success',
  result.digest?.dedupKey || '',
  result.digest?.dueBills?.length || 0,
  result.message || result.error || result.status,
  startedAt,
  finishedAt
);

console.log(JSON.stringify(result, null, 2));
if (result.status === 'failed') {
  process.exitCode = 1;
}
