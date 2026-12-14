import Database from 'better-sqlite3';
import { chmodSync, createWriteStream, statSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

/** SQLite is the source of truth for console chats: every streamed event lands here
 *  (neatly queryable) AND in a raw JSONL dump (for re-structuring later). */

mkdirSync(config.confDir, { recursive: true });
const dbFile = path.join(config.confDir, 'console.db');
export const db = new Database(dbFile);
db.pragma('journal_mode = WAL');
// Chat transcripts and now calendar subscription URLs live here, so it gets the
// same 0600 the env file gets rather than whatever umask happened to be set.
for (const f of [dbFile, dbFile + '-wal', dbFile + '-shm']) {
  try {
    chmodSync(f, 0o600);
  } catch {}
}

db.exec(`
CREATE TABLE IF NOT EXISTS chats (
  chat_id    TEXT PRIMARY KEY,
  session_id TEXT,
  cwd        TEXT NOT NULL,
  title      TEXT,
  model      TEXT,
  status     TEXT NOT NULL DEFAULT 'running',   -- running | idle | error | closed
  cost_usd   REAL NOT NULL DEFAULT 0,
  error      TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL,
  ts      INTEGER NOT NULL,
  type    TEXT NOT NULL,
  payload TEXT NOT NULL                          -- the exact WS message JSON (replayable)
);
CREATE INDEX IF NOT EXISTS events_chat ON events(chat_id, id);
`);

// migration: pinning (ignore if the column already exists)
try {
  db.exec('ALTER TABLE chats ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
} catch {}

// migration: title lock. auto_title=1 means "still waiting for the first real message
// to name this chat"; the first user message and any rename flip it to 0 for good, so
// later messages (engine restarts reset all in-memory state) can never clobber a title.
try {
  db.exec('ALTER TABLE chats ADD COLUMN auto_title INTEGER NOT NULL DEFAULT 1');
  // one-time repair for rows that predate the column: anything already carrying a real
  // title (named by its first message, or renamed by hand) is locked; rows still holding
  // the placeholder chatStarted() gave them stay open to auto-naming.
  const lock = db.prepare('UPDATE chats SET auto_title = 0 WHERE chat_id = ?');
  for (const r of db.prepare('SELECT chat_id, cwd, title FROM chats').all() as {
    chat_id: string;
    cwd: string;
    title: string | null;
  }[]) {
    const placeholder = !r.title || r.title === path.basename(r.cwd) || /^session [0-9a-f-]{4,}$/i.test(r.title);
    if (!placeholder) lock.run(r.chat_id);
  }
} catch {}

// migration: the settings a chat was started with, so reopening it restores the same
// model / permission mode / effort instead of silently falling back to the defaults.
for (const col of ['permission_mode TEXT', 'effort TEXT']) {
  try {
    db.exec(`ALTER TABLE chats ADD COLUMN ${col}`);
  } catch {}
}
try {
  db.exec("ALTER TABLE chats ADD COLUMN kind TEXT NOT NULL DEFAULT 'chat'");
} catch {}

// migration: archiving. An archived chat leaves the sidebar but keeps its history and stays searchable.
try {
  db.exec('ALTER TABLE chats ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
} catch {}

// No chat process survives a restart, but a chat whose process died mid-turn never
// wrote the `result` that marks it idle — those rows said "running" for weeks.
db.prepare("UPDATE chats SET status = 'closed' WHERE status = 'running'").run();

export function chatExists(chatId: string): boolean {
  return !!db.prepare('SELECT 1 FROM chats WHERE chat_id=?').get(chatId);
}

// A removed feature's `chamber_*` tables and the
// `chats.kind` column are left in existing databases untouched; nothing reads them.

// ---- planner: todos, calendar events, and the morning briefing -------------
db.exec(`
CREATE TABLE IF NOT EXISTS todos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  done       INTEGER NOT NULL DEFAULT 0,
  due        TEXT,                                -- ISO date, optional
  priority   INTEGER NOT NULL DEFAULT 1,          -- 0 low · 1 normal · 2 high
  source     TEXT NOT NULL DEFAULT 'user',        -- user | briefing
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS calendar_events (   -- not 'events': that name is the chat event store
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  start      TEXT NOT NULL,                       -- ISO datetime (local)
  "end"      TEXT,
  all_day    INTEGER NOT NULL DEFAULT 0,
  notes      TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS calendar_events_start ON calendar_events(start);
CREATE TABLE IF NOT EXISTS briefings (
  date         TEXT PRIMARY KEY,                  -- YYYY-MM-DD, server-local
  status       TEXT NOT NULL,                     -- generating | ready | failed
  payload      TEXT,                              -- the briefing JSON
  error        TEXT,
  generated_at INTEGER
);
`);

// migrations for rows that predate these columns
for (const stmt of [
  "ALTER TABLE todos ADD COLUMN repeat TEXT NOT NULL DEFAULT 'none'",   // none | daily | weekdays | weekly
  'ALTER TABLE todos ADD COLUMN done_at INTEGER',
  'ALTER TABLE briefings ADD COLUMN started_at INTEGER',
  'ALTER TABLE todos ADD COLUMN parent_id INTEGER',   // the completion that filed this occurrence
  'ALTER TABLE todos ADD COLUMN step_of INTEGER',     // a step belonging to a bigger todo
  'ALTER TABLE todos ADD COLUMN step_no INTEGER',
  "ALTER TABLE calendar_events ADD COLUMN source TEXT NOT NULL DEFAULT 'local'",  // local | the feed's id
  'ALTER TABLE calendar_events ADD COLUMN uid TEXT',
]) {
  try {
    db.exec(stmt);
  } catch {}
}

/** Local YYYY-MM-DD in the configured zone. Duplicated from planner.ts on purpose:
 *  planner imports this module, so importing it back would be a cycle. */
function localDay(offsetDays = 0): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.briefing.timezone || undefined,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(Date.now() + offsetDays * 86_400_000));
  const get = (t: string) => parts.find((x) => x.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

export type Repeat = 'none' | 'daily' | 'weekdays' | 'weekly';
export const REPEATS: Repeat[] = ['none', 'daily', 'weekdays', 'weekly'];

/**
 * Everything the briefing lets you change from the UI, plus what you have
 * already read and which quests you finished.
 *
 * Preferences live here rather than in config.ini because they are edited from
 * a settings screen; config.ini stays the operator's file and supplies the
 * defaults these fall back to.
 */
db.exec(`
CREATE TABLE IF NOT EXISTS prefs (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS briefing_reads (
  date    TEXT NOT NULL,
  item    TEXT NOT NULL,          -- a stable hash of the item
  read_at INTEGER NOT NULL,
  PRIMARY KEY (date, item)
);
CREATE TABLE IF NOT EXISTS briefing_links (
  date       TEXT NOT NULL,
  item       TEXT NOT NULL,
  chat_id    TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (date, item)
);
CREATE TABLE IF NOT EXISTS quest_log (
  date        TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  accepted_at INTEGER,
  done_at     INTEGER
);
CREATE TABLE IF NOT EXISTS reflections (   -- one question a day, and what you wrote back
  date       TEXT PRIMARY KEY,
  prompt     TEXT NOT NULL,
  answer     TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS item_reactions ( -- "more of this" / "less of this", fed back into the prompt
  date       TEXT NOT NULL,
  item       TEXT NOT NULL,
  title      TEXT NOT NULL,
  reaction   INTEGER NOT NULL,             -- 1 more, -1 less
  created_at INTEGER NOT NULL,
  PRIMARY KEY (date, item)
);
CREATE TABLE IF NOT EXISTS briefing_notes ( -- "tell the briefing": dated standing instructions, newest wins
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  date       TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS quest_rejections ( -- quests swapped away, so they are not proposed again
  date       TEXT NOT NULL,
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (date, title)
);
CREATE TABLE IF NOT EXISTS news_saved (      -- the reading list: items kept from the archive or the briefing
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  date      TEXT NOT NULL,                    -- the day the item was collected
  item      TEXT NOT NULL,                    -- title slug, shared by the briefing's and the archive's keys
  title     TEXT NOT NULL,
  url       TEXT,
  source    TEXT,
  half      TEXT NOT NULL DEFAULT 'tech',
  why       TEXT,
  summary   TEXT,
  icon      TEXT,                             -- the story's Phosphor icon, so the list looks like the day did
  saved_at  INTEGER NOT NULL,
  UNIQUE (date, item)
);
CREATE TABLE IF NOT EXISTS news_runs (       -- one row per day the collector ran
  date        TEXT PRIMARY KEY,
  status      TEXT NOT NULL,                -- running | ready | failed
  started_at  INTEGER,
  finished_at INTEGER,
  tech_count  INTEGER NOT NULL DEFAULT 0,
  world_count INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  log         TEXT                          -- JSON: what each lane returned
);
`);

// migration: saved rows made before the icon column
try {
  db.exec('ALTER TABLE news_saved ADD COLUMN icon TEXT');
} catch {}

export function getPref<T>(key: string, fallback: T): T {
  const row = db.prepare('SELECT value FROM prefs WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return fallback;
  }
}
export function setPref(key: string, value: unknown): void {
  db.prepare('INSERT INTO prefs (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    key,
    JSON.stringify(value),
  );
}

export function readItems(date: string): string[] {
  return (db.prepare('SELECT item FROM briefing_reads WHERE date = ?').all(date) as { item: string }[]).map((r) => r.item);
}
export function markRead(date: string, item: string, read: boolean): void {
  if (read) {
    db.prepare('INSERT OR IGNORE INTO briefing_reads (date, item, read_at) VALUES (?,?,?)').run(date, item, Date.now());
  } else {
    db.prepare('DELETE FROM briefing_reads WHERE date = ? AND item = ?').run(date, item);
  }
}

export interface QuestRow {
  date: string;
  title: string;
  accepted_at: number | null;
  done_at: number | null;
}
export function getQuest(date: string): QuestRow | null {
  return (db.prepare('SELECT * FROM quest_log WHERE date = ?').get(date) as QuestRow | undefined) ?? null;
}
export function setQuest(date: string, title: string, patch: { accepted?: boolean; done?: boolean }): QuestRow {
  const cur = getQuest(date);
  const now = Date.now();
  const accepted = patch.accepted === undefined ? cur?.accepted_at ?? null : patch.accepted ? cur?.accepted_at ?? now : null;
  const done = patch.done === undefined ? cur?.done_at ?? null : patch.done ? now : null;
  db.prepare(
    'INSERT INTO quest_log (date, title, accepted_at, done_at) VALUES (?,?,?,?) ' +
      'ON CONFLICT(date) DO UPDATE SET title=excluded.title, accepted_at=excluded.accepted_at, done_at=excluded.done_at',
  ).run(date, title, accepted, done);
  return getQuest(date)!;
}
/** Consecutive days, ending today or yesterday, on which a quest was finished. */
/** The last N days of briefings, oldest last — for the history strip. */
export function briefingHistory(days: number): BriefingRow[] {
  return db.prepare('SELECT * FROM briefings ORDER BY date DESC LIMIT ?').all(days) as BriefingRow[];
}

/** A chat started from a briefing item, so the link survives a reload. */
export function linkChat(date: string, item: string, chatId: string): void {
  db.prepare(
    'INSERT INTO briefing_links (date, item, chat_id, created_at) VALUES (?,?,?,?) ' +
      'ON CONFLICT(date, item) DO UPDATE SET chat_id = excluded.chat_id',
  ).run(date, item, chatId, Date.now());
}
export function itemLinks(date: string): Record<string, string> {
  const rows = db.prepare('SELECT item, chat_id FROM briefing_links WHERE date = ?').all(date) as { item: string; chat_id: string }[];
  return Object.fromEntries(rows.map((r) => [r.item, r.chat_id]));
}

export function questStreak(todayIso: string): { streak: number; done30: number } {
  const rows = db
    .prepare('SELECT date FROM quest_log WHERE done_at IS NOT NULL ORDER BY date DESC LIMIT 60')
    .all() as { date: string }[];
  const done = new Set(rows.map((r) => r.date));
  const day = (iso: string, back: number) => {
    const d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() - back);
    return d.toISOString().slice(0, 10);
  };
  let streak = 0;
  // a streak may end today or yesterday — the day is not over yet
  const start = done.has(todayIso) ? 0 : done.has(day(todayIso, 1)) ? 1 : -1;
  if (start >= 0) for (let i = start; done.has(day(todayIso, i)); i += 1) streak += 1;
  const cutoff = day(todayIso, 30);
  return { streak, done30: rows.filter((r) => r.date >= cutoff).length };
}

// ---------------------------------------------------------------------------
// The "better version" loop: what you wrote back, what you liked, and what all
// of it adds up to. Nothing here is a new kind of record — XP and badges are
// computed from the tables that already exist, so they can never drift from
// the todos and quests they describe.
// ---------------------------------------------------------------------------
export interface ReflectionRow {
  date: string;
  prompt: string;
  answer: string;
  updated_at: number;
}
export function getReflection(date: string): ReflectionRow | null {
  return (db.prepare('SELECT * FROM reflections WHERE date = ?').get(date) as ReflectionRow | undefined) ?? null;
}
export function setReflection(date: string, prompt: string, answer: string): ReflectionRow {
  db.prepare(
    'INSERT INTO reflections (date, prompt, answer, updated_at) VALUES (?,?,?,?) ' +
      'ON CONFLICT(date) DO UPDATE SET prompt=excluded.prompt, answer=excluded.answer, updated_at=excluded.updated_at',
  ).run(date, prompt, answer, Date.now());
  return getReflection(date)!;
}
/** Answered reflections in the last N days, newest first — the coach's memory of you. */
export function recentReflections(days: number): ReflectionRow[] {
  return db
    .prepare("SELECT * FROM reflections WHERE answer <> '' AND date >= ? ORDER BY date DESC")
    .all(localDay(-days)) as ReflectionRow[];
}

// ---- "tell the briefing" ----------------------------------------------------
export interface NoteRow {
  id: number;
  date: string;
  text: string;
  created_at: number;
}
export function addNote(date: string, text: string): NoteRow {
  const r = db.prepare('INSERT INTO briefing_notes (date, text, created_at) VALUES (?,?,?)').run(date, text, Date.now());
  return db.prepare('SELECT * FROM briefing_notes WHERE id = ?').get(r.lastInsertRowid) as NoteRow;
}
export function deleteNote(id: number): boolean {
  return db.prepare('DELETE FROM briefing_notes WHERE id = ?').run(id).changes > 0;
}
/** Newest first. Standing instructions do not expire on their own; the user deletes them. */
export function listNotes(limit = 40): NoteRow[] {
  return db.prepare('SELECT * FROM briefing_notes ORDER BY created_at DESC LIMIT ?').all(limit) as NoteRow[];
}

// ---- quests swapped away -----------------------------------------------------
export function addQuestRejection(date: string, title: string): void {
  db.prepare('INSERT OR IGNORE INTO quest_rejections (date, title, created_at) VALUES (?,?,?)').run(date, title, Date.now());
}
export function questRejections(days: number): { date: string; title: string }[] {
  return db
    .prepare('SELECT date, title FROM quest_rejections WHERE date >= ? ORDER BY created_at DESC LIMIT 30')
    .all(localDay(-days)) as { date: string; title: string }[];
}

// ---- the news collector's runs -----------------------------------------------
export interface NewsRunRow {
  date: string;
  status: 'running' | 'ready' | 'failed';
  started_at: number | null;
  finished_at: number | null;
  tech_count: number;
  world_count: number;
  error: string | null;
  /** JSON, see news.ts LaneLog */
  log: string | null;
}
export function getNewsRun(date: string): NewsRunRow | null {
  return (db.prepare('SELECT * FROM news_runs WHERE date = ?').get(date) as NewsRunRow | undefined) ?? null;
}
export function putNewsRun(row: NewsRunRow): void {
  db.prepare(
    'INSERT INTO news_runs (date, status, started_at, finished_at, tech_count, world_count, error, log) VALUES (?,?,?,?,?,?,?,?) ' +
      'ON CONFLICT(date) DO UPDATE SET status=excluded.status, started_at=excluded.started_at, finished_at=excluded.finished_at, ' +
      'tech_count=excluded.tech_count, world_count=excluded.world_count, error=excluded.error, log=excluded.log',
  ).run(row.date, row.status, row.started_at, row.finished_at, row.tech_count, row.world_count, row.error, row.log);
}
export interface SavedNewsRow {
  id: number;
  date: string;
  item: string;
  title: string;
  url: string | null;
  source: string | null;
  half: string;
  why: string | null;
  summary: string | null;
  icon: string | null;
  saved_at: number;
  /** derived: a read mark exists for this story on its day, under any kind prefix */
  read: number;
}
const SAVED_SELECT =
  'SELECT s.*, EXISTS (SELECT 1 FROM briefing_reads r WHERE r.date = s.date AND r.item LIKE \'%:\' || s.item) AS read FROM news_saved s';
export function saveNewsItem(r: Omit<SavedNewsRow, 'id' | 'saved_at' | 'read'>): { row: SavedNewsRow; existed: boolean } {
  const existing = db.prepare(`${SAVED_SELECT} WHERE s.date = ? AND s.item = ?`).get(r.date, r.item) as SavedNewsRow | undefined;
  if (existing) return { row: existing, existed: true };
  const res = db
    .prepare('INSERT INTO news_saved (date, item, title, url, source, half, why, summary, icon, saved_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(r.date, r.item, r.title, r.url, r.source, r.half, r.why, r.summary, r.icon, Date.now());
  return { row: db.prepare(`${SAVED_SELECT} WHERE s.id = ?`).get(res.lastInsertRowid) as SavedNewsRow, existed: false };
}
export function unsaveNewsItem(id: number): SavedNewsRow | null {
  const row = (db.prepare(`${SAVED_SELECT} WHERE s.id = ?`).get(id) as SavedNewsRow | undefined) ?? null;
  if (row) db.prepare('DELETE FROM news_saved WHERE id = ?').run(id);
  return row;
}
/** Newest first. The list is small enough to page on the client. */
export function listSavedNews(limit = 500): SavedNewsRow[] {
  return db.prepare(`${SAVED_SELECT} ORDER BY s.saved_at DESC LIMIT ?`).all(limit) as SavedNewsRow[];
}
/** slug → saved id, for one day — so a row can show "Saved" without a lookup each */
export function savedKeys(date: string): Record<string, number> {
  const rows = db.prepare('SELECT item, id FROM news_saved WHERE date = ?').all(date) as { item: string; id: number }[];
  return Object.fromEntries(rows.map((r) => [r.item, r.id]));
}
export function countSavedNews(): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM news_saved').get() as { n: number }).n;
}

export function listNewsRuns(limit = 400): NewsRunRow[] {
  return db.prepare('SELECT * FROM news_runs ORDER BY date DESC LIMIT ?').all(limit) as NewsRunRow[];
}

export function setReaction(date: string, item: string, title: string, reaction: 1 | -1 | 0): void {
  if (reaction === 0) {
    db.prepare('DELETE FROM item_reactions WHERE date = ? AND item = ?').run(date, item);
    return;
  }
  db.prepare(
    'INSERT INTO item_reactions (date, item, title, reaction, created_at) VALUES (?,?,?,?,?) ' +
      'ON CONFLICT(date, item) DO UPDATE SET reaction=excluded.reaction, title=excluded.title, created_at=excluded.created_at',
  ).run(date, item, title, reaction, Date.now());
}
export function reactions(date: string): Record<string, 1 | -1> {
  const rows = db.prepare('SELECT item, reaction FROM item_reactions WHERE date = ?').all(date) as { item: string; reaction: 1 | -1 }[];
  return Object.fromEntries(rows.map((r) => [r.item, r.reaction]));
}
export function recentReactions(days: number): { title: string; reaction: number; date: string }[] {
  return db
    .prepare('SELECT title, reaction, date FROM item_reactions WHERE date >= ? ORDER BY created_at DESC LIMIT 40')
    .all(localDay(-days)) as { title: string; reaction: number; date: string }[];
}

/** What one day actually held — the honest input for "yesterday". */
export interface DayStats {
  date: string;
  done: string[];
  quest: QuestRow | null;
  reads: number;
  learned: boolean;
  reflection: ReflectionRow | null;
}
export function dayStats(date: string): DayStats {
  const from = new Date(date + 'T00:00:00').getTime();
  const to = from + 86_400_000;
  const done = (
    db.prepare('SELECT text FROM todos WHERE done = 1 AND done_at >= ? AND done_at < ? AND step_of IS NULL ORDER BY done_at').all(from, to) as { text: string }[]
  ).map((r) => r.text);
  const reads = db.prepare('SELECT item FROM briefing_reads WHERE date = ?').all(date) as { item: string }[];
  return {
    date,
    done,
    quest: getQuest(date),
    reads: reads.filter((r) => !r.item.startsWith('learn:')).length,
    learned: reads.some((r) => r.item.startsWith('learn:')),
    reflection: getReflection(date),
  };
}

export interface Badge {
  id: string;
  name: string;
  hint: string;
  /** a Phosphor name from the briefing's icon list */
  icon: string;
  have: number;
  need: number;
  earned_at: number | null;
}
export interface Progress {
  xp: number;
  level: number;
  /** xp where this level started, and where the next begins */
  levelFloor: number;
  nextAt: number;
  todayXp: number;
  badges: Badge[];
}
const XP = { quest: 50, step: 10, todo: 5, habit: 10, read: 3, learn: 8, reflect: 15 } as const;

/**
 * Points and badges, derived. A finished quest is worth ten reads because
 * that is the ratio of effort; a kept habit outranks a one-off chore for the
 * same reason. Levels are quadratic so the early ones come quickly and the
 * later ones mean something.
 */
export function progress(todayIso: string): Progress {
  const questRows = db
    .prepare('SELECT date, done_at FROM quest_log WHERE done_at IS NOT NULL ORDER BY date')
    .all() as { date: string; done_at: number }[];
  const todos = db
    .prepare('SELECT done_at, repeat, step_of FROM todos WHERE done = 1 AND done_at IS NOT NULL ORDER BY done_at')
    .all() as { done_at: number; repeat: Repeat; step_of: number | null }[];
  const reads = db.prepare('SELECT item, read_at FROM briefing_reads ORDER BY read_at').all() as { item: string; read_at: number }[];
  const reflections = (db.prepare("SELECT updated_at FROM reflections WHERE answer <> '' ORDER BY updated_at").all() as { updated_at: number }[]).map(
    (r) => r.updated_at,
  );

  const quests = questRows.map((r) => r.done_at);
  const steps = todos.filter((t) => t.step_of).map((t) => t.done_at);
  const learns = reads.filter((r) => r.item.startsWith('learn:')).map((r) => r.read_at);
  const newsReads = reads.filter((r) => !r.item.startsWith('learn:')).map((r) => r.read_at);

  const events: { ts: number; xp: number }[] = [];
  for (const ts of quests) events.push({ ts, xp: XP.quest });
  for (const t of todos) events.push({ ts: t.done_at, xp: t.step_of ? XP.step : t.repeat !== 'none' ? XP.habit : XP.todo });
  for (const ts of learns) events.push({ ts, xp: XP.learn });
  for (const ts of newsReads) events.push({ ts, xp: XP.read });
  for (const ts of reflections) events.push({ ts, xp: XP.reflect });
  const xp = events.reduce((n, e) => n + e.xp, 0);
  const dayStart = new Date(todayIso + 'T00:00:00').getTime();
  const todayXp = events.filter((e) => e.ts >= dayStart).reduce((n, e) => n + e.xp, 0);
  const level = Math.floor(Math.sqrt(xp / 100)) + 1;

  // longest run of consecutive quest days, and when each milestone was crossed
  const runReached = new Map<number, number>();
  let best = 0;
  let run = 0;
  let prev: string | null = null;
  for (const q of questRows) {
    const d = new Date(prev + 'T12:00:00');
    d.setDate(d.getDate() + 1);
    run = prev && d.toISOString().slice(0, 10) === q.date ? run + 1 : 1;
    prev = q.date;
    if (run > best) best = run;
    if (!runReached.has(run)) runReached.set(run, q.done_at);
  }
  // the best streak on any one habit
  let habitBest = 0;
  let habitAt: number | null = null;
  for (const h of db.prepare("SELECT DISTINCT text, repeat FROM todos WHERE repeat <> 'none'").all() as { text: string; repeat: Repeat }[]) {
    const n = streak(h.text, h.repeat);
    if (n > habitBest) {
      habitBest = n;
      habitAt = (db.prepare('SELECT MAX(done_at) AS t FROM todos WHERE text = ? AND repeat = ? AND done = 1').get(h.text, h.repeat) as { t: number | null }).t;
    }
  }

  const count = (id: string, name: string, hint: string, icon: string, list: number[], need: number): Badge => ({
    id, name, hint, icon, need, have: Math.min(list.length, need), earned_at: list.length >= need ? list[need - 1] : null,
  });
  const streakBadge = (id: string, name: string, hint: string, icon: string, need: number): Badge => ({
    id, name, hint, icon, need, have: Math.min(best, need), earned_at: runReached.get(need) ?? null,
  });
  const badges: Badge[] = [
    count('first-light', 'First light', 'Read your first briefing item', 'Sun', newsReads, 1),
    count('quest-taker', 'Quest taker', 'Finish a quest', 'Target', quests, 1),
    streakBadge('three-in-a-row', 'Three in a row', 'Finish a quest three days running', 'Fire', 3),
    streakBadge('full-week', 'Full week', 'Seven quests in seven days', 'Trophy', 7),
    streakBadge('thirty-days', 'Thirty days', 'A month of quests without a gap', 'Confetti', 30),
    count('step-by-step', 'Step by step', 'Tick 25 quest steps', 'Compass', steps, 25),
    count('well-read', 'Well read', 'Read 25 items', 'Books', newsReads, 25),
    count('bookworm', 'Bookworm', 'Read 100 items', 'GraduationCap', newsReads, 100),
    count('scholar', 'Scholar', 'Take in ten lessons', 'Brain', learns, 10),
    count('mirror', 'Mirror', 'Write five reflections', 'Sparkle', reflections, 5),
    count('journaller', 'Journaller', 'Thirty reflections', 'Newspaper', reflections, 30),
    { id: 'habit-keeper', name: 'Habit keeper', hint: 'Keep one habit for seven days', icon: 'Lightning', need: 7, have: Math.min(habitBest, 7), earned_at: habitBest >= 7 ? habitAt : null },
  ];
  return { xp, level, levelFloor: 100 * (level - 1) ** 2, nextAt: 100 * level ** 2, todayXp, badges };
}

export interface TodoRow {
  id: number;
  text: string;
  done: number;
  due: string | null;
  priority: number;
  source: string;
  repeat: Repeat;
  done_at: number | null;
  /** for a repeating todo, the completed row whose completion filed this one */
  parent_id: number | null;
  /** for a step, the todo it breaks down; steps are never repeat successors */
  step_of: number | null;
  step_no: number | null;
  created_at: number;
  updated_at: number;
}
export interface EventRow {
  id: number;
  title: string;
  start: string;
  end: string | null;
  all_day: number;
  notes: string | null;
  /** 'local' for events typed here; otherwise the subscription's id */
  source: string;
  /** the feed's UID, so a refresh can replace rather than duplicate */
  uid: string | null;
  created_at: number;
  updated_at: number;
}
export interface BriefingRow {
  date: string;
  /** regenerating = a new run is in flight but `payload` still holds the last good one */
  status: 'generating' | 'regenerating' | 'ready' | 'failed';
  payload: string | null;
  error: string | null;
  generated_at: number | null;
  started_at: number | null;
}

/** Replace a todo's steps wholesale — used by an AI breakdown and by quest accept. */
export const setSteps = db.transaction((parentId: number, steps: { text: string; minutes?: number }[], due: string | null) => {
  db.prepare('DELETE FROM todos WHERE step_of = ? AND done = 0').run(parentId);
  const parent = db.prepare('SELECT * FROM todos WHERE id = ?').get(parentId) as TodoRow | undefined;
  if (!parent) return [];
  steps.forEach((step, i) => {
    addTodo({
      text: step.minutes ? `${step.text} (${step.minutes}m)` : step.text,
      due: due ?? parent.due,
      priority: parent.priority,
      source: parent.source,
      stepOf: parentId,
      stepNo: i + 1,
    });
  });
  return db.prepare('SELECT * FROM todos WHERE step_of = ? ORDER BY step_no').all(parentId) as TodoRow[];
});

export function stepsOf(parentId: number): TodoRow[] {
  return db.prepare('SELECT * FROM todos WHERE step_of = ? ORDER BY step_no').all(parentId) as TodoRow[];
}

export function listTodos(): TodoRow[] {
  // steps sort with their parent, so the client can render them nested
  return db
    .prepare(
      "SELECT * FROM todos ORDER BY COALESCE(step_of, id) ASC, step_of IS NOT NULL ASC, step_no ASC, done ASC, priority DESC, COALESCE(due, '9999') ASC, created_at ASC",
    )
    .all() as TodoRow[];
}
export function addTodo(t: {
  text: string;
  due?: string | null;
  priority?: number;
  source?: string;
  repeat?: Repeat;
  parentId?: number | null;
  stepOf?: number | null;
  stepNo?: number | null;
}): TodoRow {
  const now = Date.now();
  const r = db
    .prepare(
      'INSERT INTO todos (text, due, priority, source, repeat, parent_id, step_of, step_no, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
    .run(t.text, t.due ?? null, t.priority ?? 1, t.source ?? 'user', t.repeat ?? 'none', t.parentId ?? null, t.stepOf ?? null, t.stepNo ?? null, now, now);
  return db.prepare('SELECT * FROM todos WHERE id = ?').get(r.lastInsertRowid) as TodoRow;
}

/** How many days a lineage may go quiet before the streak is broken. */
function slackDays(repeat: Repeat): number {
  return repeat === 'weekly' ? 8 : repeat === 'weekdays' ? 4 : 2;
}

/** The next due date for a repeating todo, from the date it was due (or today). */
function nextDue(from: string, repeat: Repeat): string {
  const d = new Date(from + 'T12:00:00');
  if (repeat === 'daily') d.setDate(d.getDate() + 1);
  else if (repeat === 'weekly') d.setDate(d.getDate() + 7);
  else if (repeat === 'weekdays') {
    do d.setDate(d.getDate() + 1);
    while (d.getDay() === 0 || d.getDay() === 6);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Completing a repeating todo keeps the finished row (so streaks are countable)
 * and files the next occurrence. Habits are the "better version" mechanism the
 * briefing is meant to coach, and one-shot chores cannot express them.
 */
export function updateTodo(
  id: number,
  patch: Partial<Pick<TodoRow, 'text' | 'done' | 'due' | 'priority' | 'repeat'>>,
): TodoRow | null {
  const cur = db.prepare('SELECT * FROM todos WHERE id = ?').get(id) as TodoRow | undefined;
  if (!cur) return null;
  const now = Date.now();
  const becomingDone = patch.done === 1 && cur.done === 0;
  db.prepare('UPDATE todos SET text=?, done=?, due=?, priority=?, repeat=?, done_at=?, updated_at=? WHERE id=?').run(
    patch.text ?? cur.text,
    patch.done ?? cur.done,
    patch.due === undefined ? cur.due : patch.due,
    patch.priority ?? cur.priority,
    patch.repeat ?? cur.repeat,
    patch.done === undefined ? cur.done_at : patch.done ? now : null,
    now,
    id,
  );
  if (becomingDone && cur.repeat !== 'none') {
    // Advance from today when the todo was already overdue, or the "next" one is
    // filed in the past and you have to tick a week's worth to catch up.
    const today = localDay();
    const base = cur.due && cur.due > today ? cur.due : today;
    addTodo({
      text: cur.text,
      due: nextDue(base, cur.repeat),
      priority: cur.priority,
      source: cur.source,
      repeat: cur.repeat,
      parentId: id,
    });
  }
  // Un-ticking already filed the successor; leaving it behind is a permanent
  // duplicate of the same habit.
  if (patch.done === 0 && cur.done === 1 && cur.repeat !== 'none') {
    // `step_of IS NULL` matters: steps also hang off a parent, and un-ticking a
    // repeating todo must not delete the breakdown someone is working through.
    db.prepare('DELETE FROM todos WHERE parent_id = ? AND done = 0 AND step_of IS NULL').run(id);
  }
  return db.prepare('SELECT * FROM todos WHERE id = ?').get(id) as TodoRow;
}

/**
 * A real streak: consecutive completions with no gap bigger than the repeat
 * interval allows. Counting finished rows instead — which is what this did at
 * first — can never break, so a habit done twice a month reported "streak 2".
 */
export function streak(text: string, repeat: Repeat): number {
  if (repeat === 'none') return 0;
  const rows = db
    .prepare('SELECT done_at FROM todos WHERE text = ? AND repeat = ? AND done = 1 AND done_at IS NOT NULL ORDER BY done_at DESC')
    .all(text, repeat) as { done_at: number }[];
  if (!rows.length) return 0;
  const slack = slackDays(repeat) * 86_400_000;
  // a streak that stopped days ago is not a streak
  if (Date.now() - rows[0].done_at > slack) return 0;
  let n = 1;
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i - 1].done_at - rows[i].done_at > slack) break;
    n += 1;
  }
  return n;
}

/** Todos finished in the last `hours` — what yesterday actually got done. */
export function recentlyDone(hours = 30): TodoRow[] {
  return db.prepare('SELECT * FROM todos WHERE done = 1 AND done_at > ? ORDER BY done_at DESC').all(Date.now() - hours * 3_600_000) as TodoRow[];
}
export function deleteTodo(id: number): boolean {
  return db.prepare('DELETE FROM todos WHERE id = ?').run(id).changes > 0;
}

export function listEvents(from: string, to: string): EventRow[] {
  return db
    .prepare('SELECT * FROM calendar_events WHERE start < ? AND COALESCE("end", start) >= ? ORDER BY start ASC')
    .all(to, from) as EventRow[];
}
export function addEvent(e: { title: string; start: string; end?: string | null; allDay?: boolean; notes?: string | null }): EventRow {
  const now = Date.now();
  const r = db
    .prepare('INSERT INTO calendar_events (title, start, "end", all_day, notes, created_at, updated_at) VALUES (?,?,?,?,?,?,?)')
    .run(e.title, e.start, e.end ?? null, e.allDay ? 1 : 0, e.notes ?? null, now, now);
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(r.lastInsertRowid) as EventRow;
}
export function updateEvent(
  id: number,
  patch: { title?: string; start?: string; end?: string | null; allDay?: boolean; notes?: string | null },
): EventRow | null {
  const cur = db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as EventRow | undefined;
  if (!cur) return null;
  db.prepare('UPDATE calendar_events SET title=?, start=?, "end"=?, all_day=?, notes=?, updated_at=? WHERE id=?').run(
    patch.title ?? cur.title,
    patch.start ?? cur.start,
    patch.end === undefined ? cur.end : patch.end,
    patch.allDay === undefined ? cur.all_day : patch.allDay ? 1 : 0,
    patch.notes === undefined ? cur.notes : patch.notes,
    Date.now(),
    id,
  );
  return db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as EventRow;
}
export function deleteEvent(id: number): boolean {
  return db.prepare('DELETE FROM calendar_events WHERE id = ?').run(id).changes > 0;
}

/**
 * Replace one subscription's events inside a date window, in a single
 * transaction.
 *
 * Delete-then-insert rather than a per-event upsert: a recurring rule expands
 * to many rows sharing one UID, and events vanish from the feed when they are
 * cancelled upstream. Anything typed into the console is `source = 'local'` and
 * is never touched here.
 */
export const replaceFeedEvents = db.transaction(
  (feed: string, from: string, to: string, rows: { title: string; start: string; end: string | null; allDay: boolean; notes: string | null; uid: string }[]) => {
    db.prepare('DELETE FROM calendar_events WHERE source = ? AND start >= ? AND start <= ?').run(feed, from, to + 'T23:59:59');
    const now = Date.now();
    const insert = db.prepare(
      'INSERT INTO calendar_events (title, start, "end", all_day, notes, source, uid, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    );
    for (const r of rows) insert.run(r.title, r.start, r.end, r.allDay ? 1 : 0, r.notes, feed, r.uid, now, now);
    return rows.length;
  },
);

export function getEvent(id: number): EventRow | null {
  return (db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as EventRow | undefined) ?? null;
}

export function getBriefing(date: string): BriefingRow | null {
  return (db.prepare('SELECT * FROM briefings WHERE date = ?').get(date) as BriefingRow | undefined) ?? null;
}
export function putBriefing(row: BriefingRow): void {
  db.prepare(
    'INSERT INTO briefings (date, status, payload, error, generated_at, started_at) VALUES (?,?,?,?,?,?) ' +
      'ON CONFLICT(date) DO UPDATE SET status=excluded.status, payload=excluded.payload, error=excluded.error, generated_at=excluded.generated_at, started_at=excluded.started_at',
  ).run(row.date, row.status, row.payload, row.error, row.generated_at, row.started_at);
}
/**
 * The last N *days* of briefings — the memory that stops repeats. A LIMIT on
 * rows would reach back arbitrarily far on a machine that misses days, so the
 * "already covered" list must be a date window.
 */
export function recentBriefings(days = 7): BriefingRow[] {
  return db
    .prepare("SELECT * FROM briefings WHERE status IN ('ready','regenerating') AND date >= ? ORDER BY date DESC")
    .all(localDay(-days)) as BriefingRow[];
}

// ---- raw stream dump (rotating) ----
const DUMP = path.join(config.confDir, 'stream-dump.jsonl');
let dumpStream = createWriteStream(DUMP, { flags: 'a' });
let dumpBytes = existsSync(DUMP) ? statSync(DUMP).size : 0;
const DUMP_MAX = 100 * 1024 * 1024;

function dump(line: string): void {
  dumpBytes += line.length + 1;
  if (dumpBytes > DUMP_MAX) {
    dumpStream.end();
    try {
      renameSync(DUMP, DUMP + '.1');
    } catch {}
    dumpStream = createWriteStream(DUMP, { flags: 'a' });
    dumpBytes = line.length + 1;
  }
  dumpStream.write(line + '\n');
}

// ---------------------------------------------------------------------------
// Storage caps for the replay copy.
//
// Measured on a real console: 91 rows out of 2,902 held 43 MB of a 47 MB event
// store, and opening one of those chats meant shipping 32 MB of JSON to the
// browser before the first message could paint. Two things account for nearly all
// of it, and neither is ever shown to anyone:
//
//   · screenshots — a `tool_result` carrying ~650 KB of base64. The transcript
//     renders a non-text block as "[image]" (see renderToolResult in the web
//     store), so the bytes are pure ballast on replay.
//   · `event.tool_use_result` — the SDK's raw side-channel copy of the same
//     result. Nothing in this codebase reads it, and it doubles the row.
//
// So the stored copy drops that side-channel and caps every oversized string,
// saying how much it dropped. `stream-dump.jsonl` still gets the whole event —
// that file, not SQLite, is the archive of record.
// ---------------------------------------------------------------------------
const MAX_PAYLOAD = 32 * 1024;
const MAX_STRING = 8 * 1024;

function capString(text: string): string {
  if (text.length <= MAX_STRING) return text;
  const dropped = Math.round((text.length - MAX_STRING) / 1024);
  return `${text.slice(0, MAX_STRING)}\n\n… [${dropped} KB not kept for replay — the full value is in stream-dump.jsonl]`;
}

/** Cap every oversized string in the tree. Depth-bounded; arrays and objects only. */
function capDeep(node: unknown, depth = 0): void {
  if (depth > 8 || node === null || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (typeof value === 'string') {
      if (value.length > MAX_STRING) (node as Record<string, unknown>)[key] = capString(value);
    } else if (typeof value === 'object') {
      capDeep(value, depth + 1);
    }
  }
}

/** The JSON that goes into `events`. Anything under the cap passes through untouched. */
function payloadForStorage(msg: Record<string, unknown>, full: string): string {
  if (full.length <= MAX_PAYLOAD) return full;
  let copy: any;
  try {
    copy = structuredClone(msg);
  } catch {
    return full.slice(0, MAX_PAYLOAD); // unclonable: better a big row than a lost one
  }
  if (copy?.event && typeof copy.event === 'object' && 'tool_use_result' in copy.event) {
    delete copy.event.tool_use_result;
  }
  capDeep(copy);
  const capped = JSON.stringify(copy);
  return capped.length < full.length ? capped : full;
}

// ---- prepared statements ----
const insertEvent = db.prepare('INSERT INTO events (chat_id, ts, type, payload) VALUES (?, ?, ?, ?)');
const upsertChat = db.prepare(`
  INSERT INTO chats (chat_id, session_id, cwd, title, model, permission_mode, effort, status, created_at, updated_at)
  VALUES (@chatId, @sessionId, @cwd, @title, @model, @permissionMode, @effort, 'running', @now, @now)
  ON CONFLICT(chat_id) DO UPDATE SET
    status='running',
    model           = COALESCE(NULLIF(@model, ''), model),
    permission_mode = COALESCE(NULLIF(@permissionMode, ''), permission_mode),
    effort          = COALESCE(NULLIF(@effort, ''), effort),
    updated_at=@now
`);
const updChatCols = db.prepare(`
  UPDATE chats SET
    session_id = COALESCE(@sessionId, session_id),
    title      = COALESCE(@title, title),
    model      = COALESCE(@model, model),
    status     = COALESCE(@status, status),
    error      = @error,
    cost_usd   = cost_usd + @costDelta,
    updated_at = @now
  WHERE chat_id = @chatId
`);
const claimAutoTitle = db.prepare(`
  UPDATE chats SET title = @title, auto_title = 0, status = 'running', updated_at = @now
  WHERE chat_id = @chatId AND auto_title = 1
`);
const touchChat = db.prepare(`
  UPDATE chats SET status = 'running', error = NULL, updated_at = @now WHERE chat_id = @chatId
`);

/** Chat ids deleted during this process's lifetime. Closing an engine session emits
 *  `chat.closed` (or an error) asynchronously, well after the rows are gone — without
 *  this, those late events would land back in `events` as unreachable orphans. Ids are
 *  `c<epoch>-<counter>` and never reused, so a tombstone is safe forever. */
const deleted = new Set<string>();

export interface ChatSettings {
  model: string;
  permissionMode: string;
  effort: string;
}

export function chatStarted(chatId: string, cwd: string, title: string | null, settings?: ChatSettings): void {
  if (deleted.has(chatId)) return;
  upsertChat.run({
    chatId,
    sessionId: null,
    cwd,
    title,
    model: settings?.model ?? '',
    permissionMode: settings?.permissionMode ?? '',
    effort: settings?.effort ?? '',
    now: Date.now(),
  });
}

/** Remember a settings change made on a live chat (model / permission mode / effort). */
export function setChatSettings(chatId: string, patch: Partial<ChatSettings>): void {
  if (deleted.has(chatId)) return;
  const cols: string[] = [];
  const args: unknown[] = [];
  if (patch.model !== undefined) (cols.push('model = ?'), args.push(patch.model || null));
  if (patch.permissionMode !== undefined) (cols.push('permission_mode = ?'), args.push(patch.permissionMode || null));
  if (patch.effort !== undefined) (cols.push('effort = ?'), args.push(patch.effort || null));
  if (cols.length === 0) return;
  args.push(chatId);
  db.prepare(`UPDATE chats SET ${cols.join(', ')} WHERE chat_id = ?`).run(...(args as any[]));
}

/** Persist one WS-shaped message. Returns the event row id (used as replay cursor). */
export function recordEvent(chatId: string, msg: Record<string, unknown>): number {
  if (deleted.has(chatId)) return 0;
  const now = Date.now();
  const json = JSON.stringify(msg);
  dump(json); // the dump always gets the whole thing
  const type =
    msg.type === 'chat.event' ? `sdk.${(msg as any).event?.type ?? 'unknown'}` : String(msg.type ?? 'unknown');
  // stream deltas are high-volume noise for the DB; the dump keeps them raw
  const isDelta = type === 'sdk.stream_event';
  const id = isDelta ? 0 : Number(insertEvent.run(chatId, now, type, payloadForStorage(msg, json)).lastInsertRowid);

  const e: any = msg;
  if (e.type === 'chat.started') {
    updChatCols.run({ chatId, sessionId: e.sessionId, title: null, model: e.init?.model ?? null, status: 'running', error: null, costDelta: 0, now });
  } else if (e.type === 'chat.event' && e.event?.type === 'result') {
    // `total_cost_usd` is a running total per process; the engine adds the turn's own share
    const costDelta = typeof e.event.cost_delta_usd === 'number' ? e.event.cost_delta_usd : e.event.total_cost_usd ?? 0;
    updChatCols.run({ chatId, sessionId: null, title: null, model: null, status: 'idle', error: null, costDelta, now });
  } else if (e.type === 'chat.error') {
    updChatCols.run({ chatId, sessionId: null, title: null, model: null, status: 'error', error: String(e.error ?? ''), costDelta: 0, now });
  } else if (e.type === 'chat.closed') {
    updChatCols.run({ chatId, sessionId: null, title: null, model: null, status: 'closed', error: null, costDelta: 0, now });
  }
  return id;
}

export function recordUserMessage(chatId: string, text: string, uuid?: string): void {
  if (deleted.has(chatId)) return;
  const now = Date.now();
  // `uuid`: the id the CLI keeps this message's file checkpoint under (Restore files)
  const msg = { type: 'chat.user_message', chatId, text, ...(uuid ? { uuid } : {}) };
  dump(JSON.stringify(msg));
  insertEvent.run(chatId, now, 'user_message', JSON.stringify(msg));
  // the FIRST real message names the chat and locks the title; a no-op afterwards
  claimAutoTitle.run({ chatId, title: text.slice(0, 42), now });
  touchChat.run({ chatId, now });
}

/** True once a chat holds any conversation row — an import must never run twice or land after live turns. */
export function chatHasConversation(chatId: string): boolean {
  return !!db
    .prepare("SELECT 1 FROM events WHERE chat_id = ? AND type IN ('user_message', 'sdk.assistant') LIMIT 1")
    .get(chatId);
}

/**
 * Seed a chat's history from a `~/.claude` transcript (see transcriptAsEvents).
 * One transaction, capped like live events, and a no-op if the chat already has
 * a conversation — checked here, synchronously, so two racing imports cannot both land.
 */
export function importEvents(chatId: string, rows: { type: string; msg: Record<string, unknown> }[]): number {
  if (deleted.has(chatId) || chatHasConversation(chatId)) return 0;
  const now = Date.now();
  db.transaction(() => {
    for (const r of rows) insertEvent.run(chatId, now, r.type, payloadForStorage(r.msg, JSON.stringify(r.msg)));
  })();
  return rows.length;
}

/**
 * Rewrite oversized event rows down to the storage cap (the replay copy only —
 * `stream-dump.jsonl` keeps the original bytes). Used by the monthly maintenance
 * job and the `compact-events` script; `apply: false` only measures.
 */
export function compactOversizedEvents(apply: boolean): {
  rows: number;
  changed: number;
  before: number;
  after: number;
  byChat: Map<string, { rows: number; saved: number }>;
} {
  const rows = db
    .prepare('SELECT id, chat_id, payload FROM events WHERE length(payload) > ?')
    .all(MAX_PAYLOAD) as { id: number; chat_id: string; payload: string }[];
  const update = db.prepare('UPDATE events SET payload = ? WHERE id = ?');
  const out = { rows: rows.length, changed: 0, before: 0, after: 0, byChat: new Map<string, { rows: number; saved: number }>() };
  db.transaction(() => {
    for (const r of rows) {
      const capped = capExistingPayload(r.payload);
      out.before += r.payload.length;
      out.after += (capped ?? r.payload).length;
      if (capped === null) continue;
      out.changed += 1;
      const acc = out.byChat.get(r.chat_id) ?? { rows: 0, saved: 0 };
      acc.rows += 1;
      acc.saved += r.payload.length - capped.length;
      out.byChat.set(r.chat_id, acc);
      if (apply) update.run(capped, r.id);
    }
  })();
  return out;
}

// ---- monthly maintenance (maintenance.ts) ----
db.exec(`
CREATE TABLE IF NOT EXISTS maintenance_runs (   -- one row per month the housekeeping ran
  month       TEXT PRIMARY KEY,                 -- YYYY-MM, server-local
  status      TEXT NOT NULL,                    -- running | done | failed
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  error       TEXT,
  log         TEXT                              -- JSON: what each step did
);
`);
export interface MaintenanceRunRow {
  month: string;
  status: 'running' | 'done' | 'failed';
  started_at: number;
  finished_at: number | null;
  error: string | null;
  log: string | null;
}
export function getMaintenanceRun(month: string): MaintenanceRunRow | null {
  return (db.prepare('SELECT * FROM maintenance_runs WHERE month = ?').get(month) as MaintenanceRunRow | undefined) ?? null;
}
export function lastMaintenanceRun(): MaintenanceRunRow | null {
  return (db.prepare('SELECT * FROM maintenance_runs ORDER BY started_at DESC LIMIT 1').get() as MaintenanceRunRow | undefined) ?? null;
}
export function storeCounts(): { chats: number; archived: number; events: number } {
  const c = db.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(archived), 0) AS a FROM chats').get() as { n: number; a: number };
  // MAX(id) rather than COUNT(*): counting a few hundred thousand rows on every page view is not worth exactness
  const e = db.prepare('SELECT COALESCE(MAX(id), 0) AS n FROM events').get() as { n: number };
  return { chats: c.n, archived: c.a, events: e.n };
}
export function putMaintenanceRun(row: MaintenanceRunRow): void {
  db.prepare(
    'INSERT INTO maintenance_runs (month, status, started_at, finished_at, error, log) VALUES (?,?,?,?,?,?) ' +
      'ON CONFLICT(month) DO UPDATE SET status=excluded.status, started_at=excluded.started_at, ' +
      'finished_at=excluded.finished_at, error=excluded.error, log=excluded.log',
  ).run(row.month, row.status, row.started_at, row.finished_at, row.error, row.log);
}

/** Used by the `compact-events` maintenance script to shrink rows written before
 *  the cap existed. Same rules as the write path, so old and new rows match. */
export function capExistingPayload(payload: string): string | null {
  if (payload.length <= MAX_PAYLOAD) return null;
  try {
    const capped = payloadForStorage(JSON.parse(payload) as Record<string, unknown>, payload);
    return capped.length < payload.length ? capped : null;
  } catch {
    return null;
  }
}

export function rawDb(): Database.Database {
  return db;
}

export interface ChatRow {
  chat_id: string;
  session_id: string | null;
  cwd: string;
  title: string | null;
  updated_at: number;
  archived: number;
  [column: string]: unknown;
}

/** Pinned first, then newest. Archived chats are a separate list, never mixed in.
 *  `excludeFolders` (work mode) drops chats in those folders or under them — in SQL,
 *  so the page size and the "more" probe stay right. A prefix compare, not LIKE: a
 *  path may contain `_` or `%`. */
export function listChats(
  limit = 30,
  offset = 0,
  archived = false,
  excludeFolders: string[] = [],
  /** a workspace: only chats in this folder or under it */
  onlyUnder: string | null = null,
): ChatRow[] {
  const not = excludeFolders.map(() => ' AND NOT (cwd = ? OR substr(cwd, 1, ?) = ?)').join('');
  const args: unknown[] = excludeFolders.flatMap((f) => [f, f.length + 1, f + '/']);
  const under = onlyUnder ? ' AND (cwd = ? OR substr(cwd, 1, ?) = ?)' : '';
  if (onlyUnder) args.push(onlyUnder, onlyUnder.length + 1, onlyUnder + '/');
  return db
    .prepare(`SELECT * FROM chats WHERE archived = ?${not}${under} ORDER BY pinned DESC, updated_at DESC LIMIT ? OFFSET ?`)
    .all(archived ? 1 : 0, ...args, limit, offset) as ChatRow[];
}

export function getChat(chatId: string): ChatRow | null {
  return (db.prepare('SELECT * FROM chats WHERE chat_id = ?').get(chatId) as ChatRow | undefined) ?? null;
}

/** Every chat, as the search index needs it (archived ones included). */
export function chatIndexRows(): { chat_id: string; session_id: string | null; cwd: string; title: string | null; updated_at: number }[] {
  return db.prepare('SELECT chat_id, session_id, cwd, title, updated_at FROM chats').all() as any;
}

/** Conversation rows past a cursor, oldest first — the search index follows the store with this. */
export function conversationRowsAfter(after: number, limit: number): { id: number; chat_id: string; type: string; payload: string }[] {
  return db
    .prepare("SELECT id, chat_id, type, payload FROM events WHERE id > ? AND type IN ('user_message', 'sdk.assistant') ORDER BY id LIMIT ?")
    .all(after, limit) as any;
}

export function setChatMeta(chatId: string, meta: { title?: string; pinned?: boolean; archived?: boolean }): void {
  // a hand-picked title wins forever: lock it so no later message re-titles the chat
  if (meta.title !== undefined)
    db.prepare('UPDATE chats SET title = ?, auto_title = 0, updated_at = updated_at WHERE chat_id = ?').run(
      meta.title.slice(0, 120),
      chatId,
    );
  if (meta.pinned !== undefined) db.prepare('UPDATE chats SET pinned = ? WHERE chat_id = ?').run(meta.pinned ? 1 : 0, chatId);
  // archiving unpins: a pinned chat that is not in the list would be a contradiction
  if (meta.archived !== undefined)
    db.prepare('UPDATE chats SET archived = ?, pinned = CASE WHEN ? = 1 THEN 0 ELSE pinned END WHERE chat_id = ?').run(
      meta.archived ? 1 : 0,
      meta.archived ? 1 : 0,
      chatId,
    );
}

export function chatEvents(chatId: string, afterId = 0, limit = 5000): { id: number; type: string; payload: string }[] {
  return db
    .prepare('SELECT id, type, payload FROM events WHERE chat_id = ? AND id > ? ORDER BY id LIMIT ?')
    .all(chatId, afterId, limit) as any;
}

/** The conversation's text-bearing rows, oldest first — what the API fallback resends. */
export function chatTranscriptRows(chatId: string): { type: string; payload: string }[] {
  return db
    .prepare("SELECT type, payload FROM events WHERE chat_id = ? AND type IN ('user_message', 'sdk.assistant') ORDER BY id")
    .all(chatId) as any;
}

/** Drop a chat and its whole event history. The raw stream dump keeps the bytes —
 *  this removes the chat from the console, not from `~/.claude` or the JSONL dump. */
export function deleteChat(chatId: string): { deleted: boolean } {
  deleted.add(chatId);
  const del = db.transaction((id: string) => {
    db.prepare('DELETE FROM events WHERE chat_id = ?').run(id);
    return db.prepare('DELETE FROM chats WHERE chat_id = ?').run(id).changes > 0;
  });
  return { deleted: del(chatId) };
}
