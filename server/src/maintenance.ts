import { createReadStream, createWriteStream, existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { config } from './config.js';
import * as store from './db.js';
import { chatEngine } from './chat/engine.js';
import { fallbackChatIds } from './chat/fallback.js';

/**
 * Monthly housekeeping for ~/.config/claude-console. No model calls, nothing
 * deleted: what leaves the state folder is MOVED to [maintenance] archive_dir.
 *
 *  1. back up console.db (online backup → console.db.pre-maintenance, replaced each run)
 *  2. shrink oversized event rows to the storage cap (the replay copy only)
 *  3. gzip the rotated stream dump into the archive — rotation renames over
 *     `stream-dump.jsonl.1`, so whatever is not archived is lost at the next one
 *  4. archive browser-tool leftovers older than 30 days: ai.ts runs with the state
 *     folder as its cwd, so Playwright MCP snapshots (.playwright-mcp/) and the
 *     `*.yml` files a model saves land there and were never cleaned up
 *  5. archive the console's own one-shot transcripts older than 30 days: every
 *     /api/ai run (news lanes, the briefing) is a Claude Code session with the state
 *     folder as its cwd — files that nobody resumes. If you raise the CLI's
 *     `cleanupPeriodDays` (recommended, see CLAUDE.md), nothing else removes them. A session a console chat points at is never moved.
 *  6. VACUUM, truncate the WAL, PRAGMA optimize
 *
 * Runs on [maintenance] day at [maintenance] hour, server-local time, with
 * catch-up: a machine asleep then runs it when it wakes, within the same month.
 * It waits while any chat or API-fallback turn is in flight — VACUUM blocks the
 * event loop for a few seconds.
 */

const SNAPSHOT_AGE_MS = 30 * 86_400_000;
const RETRY_AFTER_MS = 24 * 3600_000;
let running = false;

const pad = (n: number) => String(n).padStart(2, '0');
const monthOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
const dayOf = (d: Date) => `${monthOf(d)}-${pad(d.getDate())}`;

async function sizeOf(file: string): Promise<number> {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return 0;
  }
}

/** The database's footprint on disk, WAL included. */
async function dbBytes(): Promise<number> {
  const db = path.join(config.confDir, 'console.db');
  return (await sizeOf(db)) + (await sizeOf(`${db}-wal`));
}

/** rename (never over an existing file), or copy + unlink across filesystems. */
async function moveFile(from: string, wanted: string): Promise<void> {
  await fs.mkdir(path.dirname(wanted), { recursive: true, mode: 0o700 });
  const ext = path.extname(wanted);
  let to = wanted;
  for (let i = 2; existsSync(to); i++) to = `${wanted.slice(0, wanted.length - ext.length)}-${i}${ext}`;
  try {
    await fs.rename(from, to);
  } catch (e: any) {
    if (e?.code !== 'EXDEV') throw e;
    await fs.copyFile(from, to);
    await fs.unlink(from);
  }
}

async function backupDb(): Promise<number> {
  const dest = path.join(config.confDir, 'console.db.pre-maintenance');
  const tmp = `${dest}.tmp`;
  await fs.rm(tmp, { force: true });
  await store.rawDb().backup(tmp); // online and incremental: the app keeps running
  await fs.chmod(tmp, 0o600); // it is every chat ever had
  await fs.rename(tmp, dest);
  return sizeOf(dest);
}

async function archiveRotatedDump(dir: string): Promise<{ archived: string | null; bytes: number }> {
  const rotated = path.join(config.confDir, 'stream-dump.jsonl.1');
  if (!existsSync(rotated)) return { archived: null, bytes: 0 };
  // claim it first: a rotation during the gzip would otherwise rename a NEW
  // file over the one being compressed, and the unlink below would take that
  const claimed = `${rotated}.archiving-${Date.now()}`;
  await fs.rename(rotated, claimed);
  const stamp = dayOf((await fs.stat(claimed)).mtime);
  let dest = path.join(dir, `stream-dump-${stamp}.jsonl.gz`);
  for (let i = 2; existsSync(dest); i++) dest = path.join(dir, `stream-dump-${stamp}-${i}.jsonl.gz`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await pipeline(createReadStream(claimed), createGzip(), createWriteStream(dest, { mode: 0o600 }));
  const bytes = await sizeOf(dest);
  if (bytes === 0) throw new Error(`gzip of ${claimed} came out empty; the original is kept`);
  await fs.unlink(claimed);
  return { archived: dest, bytes };
}

async function archiveSnapshots(dir: string): Promise<number> {
  const cutoff = Date.now() - SNAPSHOT_AGE_MS;
  let moved = 0;
  const sweep = async (from: string, to: string, match: (name: string) => boolean) => {
    let names: string[];
    try {
      names = await fs.readdir(from);
    } catch {
      return; // nothing there yet
    }
    for (const name of names) {
      if (!match(name)) continue;
      const file = path.join(from, name);
      const st = await fs.stat(file).catch(() => null);
      if (!st?.isFile() || st.mtimeMs > cutoff) continue;
      await moveFile(file, path.join(to, name));
      moved++;
    }
  };
  await sweep(path.join(config.confDir, '.playwright-mcp'), path.join(dir, 'playwright-mcp'), () => true);
  await sweep(config.confDir, path.join(dir, 'playwright-mcp'), (n) => n.endsWith('.yml'));
  return moved;
}

async function archiveAiTranscripts(dir: string): Promise<{ moved: number; bytes: number }> {
  // the CLI's project folder for a cwd: every non-alphanumeric character becomes '-'
  const from = path.join(config.claudeDir, 'projects', config.confDir.replace(/[^a-zA-Z0-9]/g, '-'));
  const cutoff = Date.now() - SNAPSHOT_AGE_MS;
  const inUse = new Set(
    (store.rawDb().prepare('SELECT session_id FROM chats WHERE session_id IS NOT NULL').all() as { session_id: string }[]).map(
      (r) => r.session_id,
    ),
  );
  let names: string[];
  try {
    names = await fs.readdir(from);
  } catch {
    return { moved: 0, bytes: 0 };
  }
  let moved = 0;
  let bytes = 0;
  for (const name of names) {
    if (!name.endsWith('.jsonl') || inUse.has(name.slice(0, -6))) continue;
    const file = path.join(from, name);
    const st = await fs.stat(file).catch(() => null);
    if (!st?.isFile() || st.mtimeMs > cutoff) continue;
    await moveFile(file, path.join(dir, 'ai-transcripts', name));
    moved++;
    bytes += st.size;
  }
  return { moved, bytes };
}

async function runMaintenance(month: string): Promise<void> {
  running = true;
  const startedAt = Date.now();
  store.putMaintenanceRun({ month, status: 'running', started_at: startedAt, finished_at: null, error: null, log: null });
  const dir = path.join(config.maintenance.archiveDir, month);
  const log: Record<string, unknown> = { dbBytesBefore: await dbBytes() };
  try {
    log.backupBytes = await backupDb();
    const c = store.compactOversizedEvents(true);
    log.compacted = { rows: c.changed, of: c.rows, savedBytes: c.before - c.after };
    log.dump = await archiveRotatedDump(dir);
    log.snapshotsArchived = await archiveSnapshots(dir);
    log.aiTranscripts = await archiveAiTranscripts(dir);
    const db = store.rawDb();
    db.exec('VACUUM');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.pragma('optimize');
    log.dbBytesAfter = await dbBytes();
    store.putMaintenanceRun({ month, status: 'done', started_at: startedAt, finished_at: Date.now(), error: null, log: JSON.stringify(log) });
    console.log(`[maintenance] ${month} done:`, JSON.stringify(log));
  } catch (e: any) {
    const error = String(e?.message ?? e);
    store.putMaintenanceRun({ month, status: 'failed', started_at: startedAt, finished_at: Date.now(), error, log: JSON.stringify(log) });
    console.error(`[maintenance] ${month} failed:`, error, JSON.stringify(log));
  } finally {
    running = false;
    cached = null; // the sizes just changed
  }
}

/**
 * "Run now" from the Storage page. The same steps as the monthly run, recorded under
 * this month — so the scheduled run for the month counts as done. No model calls.
 */
export function runMaintenanceNow(): { started: boolean; reason?: string } {
  if (running) return { started: false, reason: 'Maintenance is already running.' };
  if (chatEngine.busyCount() > 0 || fallbackChatIds().length > 0)
    return { started: false, reason: 'A chat is mid-answer — maintenance pauses the server for a few seconds, so it waits for that to finish.' };
  void runMaintenance(monthOf(new Date()));
  return { started: true };
}

/** Bytes and file count under a folder; unreadable entries count as nothing. */
async function usage(dir: string, match: (name: string) => boolean = () => true): Promise<{ bytes: number; files: number }> {
  const total = { bytes: 0, files: 0 };
  const walk = async (folder: string, top: boolean): Promise<void> => {
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) await walk(full, false);
      else if (entry.isFile() && (!top || match(entry.name))) {
        total.bytes += await sizeOf(full);
        total.files += 1;
      }
    }
  };
  await walk(dir, true);
  return total;
}

export interface StorageReport {
  database: { bytes: number; chats: number; archived: number; events: number };
  backup: { bytes: number; at: number | null };
  searchIndex: { bytes: number };
  streamDump: { bytes: number };
  uploads: { bytes: number; files: number };
  /** `~/.claude/projects`: every Claude Code session on this machine; `automated` is the console's own one-shot runs */
  transcripts: { bytes: number; files: number; automated: { bytes: number; files: number }; retentionDays: number };
  archive: { bytes: number; files: number; dir: string };
  maintenance: { enabled: boolean; day: number; hour: number; running: boolean; last: store.MaintenanceRunRow | null };
}

let cached: { at: number; report: StorageReport } | null = null;

/** Sizes of everything the console keeps on disk. Walking ~/.claude takes a moment, so it is cached briefly. */
export async function storageReport(fresh = false): Promise<StorageReport> {
  const maintenance = {
    enabled: config.maintenance.enabled,
    day: config.maintenance.day,
    hour: config.maintenance.hour,
    running,
    last: store.lastMaintenanceRun(),
  };
  if (!fresh && cached && Date.now() - cached.at < 60_000)
    return { ...cached.report, database: { ...cached.report.database, ...store.storeCounts() }, maintenance };
  const conf = (name: string) => path.join(config.confDir, name);
  const projects = path.join(config.claudeDir, 'projects');
  const backupStat = await fs.stat(conf('console.db.pre-maintenance')).catch(() => null);
  let retentionDays = 30; // the CLI's default when settings.json does not say
  try {
    const days = JSON.parse(await fs.readFile(path.join(config.claudeDir, 'settings.json'), 'utf8')).cleanupPeriodDays;
    if (typeof days === 'number' && days >= 0) retentionDays = days;
  } catch {}
  const [all, automated, uploads, archive] = await Promise.all([
    usage(projects),
    usage(path.join(projects, config.confDir.replace(/[^a-zA-Z0-9]/g, '-'))),
    usage(config.uploadsDir),
    usage(config.maintenance.archiveDir),
  ]);
  const report: StorageReport = {
    database: { bytes: await dbBytes(), ...store.storeCounts() },
    backup: { bytes: backupStat?.size ?? 0, at: backupStat?.mtimeMs ?? null },
    searchIndex: { bytes: (await sizeOf(conf('chat-search.db'))) + (await sizeOf(conf('chat-search.db-wal'))) },
    streamDump: { bytes: (await sizeOf(conf('stream-dump.jsonl'))) + (await sizeOf(conf('stream-dump.jsonl.1'))) },
    uploads,
    transcripts: { ...all, automated, retentionDays },
    archive: { ...archive, dir: config.maintenance.archiveDir },
    maintenance,
  };
  cached = { at: Date.now(), report };
  return report;
}

export function startMaintenanceScheduler(): void {
  const tick = () => {
    if (!config.maintenance.enabled || running) return;
    const now = new Date();
    if (now.getDate() < config.maintenance.day || (now.getDate() === config.maintenance.day && now.getHours() < config.maintenance.hour))
      return;
    const month = monthOf(now);
    const prior = store.getMaintenanceRun(month);
    if (prior?.status === 'done') return;
    // a run that died with the process stays 'running'; treat it like a failure
    if (prior && Date.now() - prior.started_at < RETRY_AFTER_MS) return;
    if (chatEngine.busyCount() > 0 || fallbackChatIds().length > 0) return; // next tick
    void runMaintenance(month);
  };
  setTimeout(tick, 90_000);
  setInterval(tick, 10 * 60_000);
}
