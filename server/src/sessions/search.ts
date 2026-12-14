import Database from 'better-sqlite3';
import { createReadStream, mkdirSync, promises as fs, chmodSync } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export interface SearchHit {
  projectId: string;
  sessionId: string;
  cwd: string | null;
  title: string | null;
  lastPrompt: string | null;
  mtime: string;
  role: 'user' | 'assistant' | 'title';
  snippet: string;
  matchText: string;
  /** The console chat that owns this conversation, when there is one — open it instead of resuming a copy. */
  chatId: string | null;
}

/**
 * The console's own event store, as the index sees it. Chats whose `~/.claude`
 * transcript the CLI has deleted exist nowhere else, so they are indexed from here.
 */
export interface ChatSource {
  /** conversation rows (`user_message`, `sdk.assistant`) with id > after, oldest first */
  rowsAfter(after: number, limit: number): { id: number; chat_id: string; type: string; payload: string }[];
  chats(): { chat_id: string; session_id: string | null; cwd: string; title: string | null; updated_at: number }[];
}

interface FileRow {
  project_id: string;
  session_id: string;
  size: number;
  mtime_ms: number;
  offset: number;
  cwd: string | null;
  title: string | null;
  last_prompt: string | null;
}
interface Document {
  projectId: string;
  sessionId: string;
  role: string;
  text: string;
}

/** A private, resumable FTS index of user and assistant prose in ~/.claude/projects.
 * No tools, tool results, thinking, subagents or synthetic harness messages are indexed. */
export class ChatSearchIndex {
  private db: Database.Database;
  private root: string;
  private updating: Promise<void> | null = null;
  private refreshedAt = 0;
  private progress = { done: 0, total: 0 };
  private insert: Database.Statement;
  private upsertFile: Database.Statement;
  private source: ChatSource | null;
  private skip: Set<string>;

  /** `skipProjects`: project folders that are never conversations (the console's own one-shot AI runs). */
  constructor(root: string, dbFile: string, source: ChatSource | null = null, skipProjects: string[] = []) {
    this.root = root;
    this.source = source;
    this.skip = new Set(skipProjects);
    mkdirSync(path.dirname(dbFile), { recursive: true });
    this.db = new Database(dbFile);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS search_files (
        project_id TEXT NOT NULL, session_id TEXT NOT NULL,
        size INTEGER NOT NULL, mtime_ms INTEGER NOT NULL, offset INTEGER NOT NULL,
        cwd TEXT, title TEXT, last_prompt TEXT,
        PRIMARY KEY (project_id, session_id)
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS search_text USING fts5(
        text, project_id UNINDEXED, session_id UNINDEXED, role UNINDEXED,
        tokenize='unicode61'
      );
      CREATE VIRTUAL TABLE IF NOT EXISTS chat_text USING fts5(
        text, chat_id UNINDEXED, role UNINDEXED,
        tokenize='unicode61'
      );
      CREATE TABLE IF NOT EXISTS chat_seen (chat_id TEXT PRIMARY KEY);
      CREATE TABLE IF NOT EXISTS chat_cursor (id INTEGER PRIMARY KEY CHECK(id=1), last_event INTEGER NOT NULL);
    `);
    for (const file of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`]) {
      try { chmodSync(file, 0o600); } catch {}
    }
    this.insert = this.db.prepare('INSERT INTO search_text (text, project_id, session_id, role) VALUES (?, ?, ?, ?)');
    this.upsertFile = this.db.prepare(`
      INSERT INTO search_files (project_id, session_id, size, mtime_ms, offset, cwd, title, last_prompt)
      VALUES (@project_id, @session_id, @size, @mtime_ms, @offset, @cwd, @title, @last_prompt)
      ON CONFLICT(project_id, session_id) DO UPDATE SET
        size=excluded.size, mtime_ms=excluded.mtime_ms, offset=excluded.offset,
        cwd=excluded.cwd, title=excluded.title, last_prompt=excluded.last_prompt
    `);
  }

  /** Starts one background pass; a query can report progress instead of hanging. */
  refresh(): void {
    if (this.updating || Date.now() - this.refreshedAt < 15_000) return;
    this.updating = this.indexAll()
      .catch((error) => console.error('[chat search] indexing failed:', error))
      .finally(() => { this.updating = null; this.refreshedAt = Date.now(); });
  }

  private async indexAll(): Promise<void> {
    const found: { projectId: string; sessionId: string; file: string; size: number; mtimeMs: number }[] = [];
    const dirs = await fs.readdir(this.root, { withFileTypes: true }).catch(() => []);
    for (const dir of dirs) {
      if (!dir.isDirectory() || !/^[a-zA-Z0-9-]+$/.test(dir.name) || this.skip.has(dir.name)) continue;
      const folder = path.join(this.root, dir.name);
      const files = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
      for (const file of files) {
        if (!file.isFile() || !/^[a-zA-Z0-9-]+\.jsonl$/.test(file.name) || file.name.startsWith('agent-')) continue;
        const full = path.join(folder, file.name);
        const stat = await fs.stat(full).catch(() => null);
        if (!stat) continue;
        found.push({ projectId: dir.name, sessionId: file.name.slice(0, -6), file: full,
          size: stat.size, mtimeMs: stat.mtimeMs });
      }
    }
    this.progress = { done: 0, total: found.length };
    const present = new Set(found.map((f) => `${f.projectId}/${f.sessionId}`));
    for (const row of this.db.prepare('SELECT project_id, session_id FROM search_files').all() as Pick<FileRow, 'project_id' | 'session_id'>[]) {
      if (present.has(`${row.project_id}/${row.session_id}`)) continue;
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM search_text WHERE project_id = ? AND session_id = ?').run(row.project_id, row.session_id);
        this.db.prepare('DELETE FROM search_files WHERE project_id = ? AND session_id = ?').run(row.project_id, row.session_id);
      })();
    }
    // Recent conversations are searchable first during the initial pass.
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    // the console's own chats first: there are few of them and they are the ones with no other copy
    await this.indexChats();
    for (const file of found) {
      await this.indexFile(file);
      this.progress.done += 1;
    }
  }

  /** Follow the event store by row id; a deleted chat's text leaves the index with it. */
  private async indexChats(): Promise<void> {
    if (!this.source) return;
    const live = new Set(this.source.chats().map((c) => c.chat_id));
    for (const row of this.db.prepare('SELECT chat_id FROM chat_seen').all() as { chat_id: string }[]) {
      if (live.has(row.chat_id)) continue;
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM chat_text WHERE chat_id = ?').run(row.chat_id);
        this.db.prepare('DELETE FROM chat_seen WHERE chat_id = ?').run(row.chat_id);
      })();
    }
    const add = this.db.prepare('INSERT INTO chat_text (text, chat_id, role) VALUES (?, ?, ?)');
    const seen = this.db.prepare('INSERT OR IGNORE INTO chat_seen (chat_id) VALUES (?)');
    const move = this.db.prepare(
      'INSERT INTO chat_cursor (id, last_event) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET last_event = excluded.last_event',
    );
    let cursor = (this.db.prepare('SELECT last_event FROM chat_cursor WHERE id = 1').get() as { last_event: number } | undefined)?.last_event ?? 0;
    for (;;) {
      const rows = this.source.rowsAfter(cursor, 500);
      if (!rows.length) break;
      cursor = rows[rows.length - 1].id;
      this.db.transaction(() => {
        for (const row of rows) {
          if (!live.has(row.chat_id)) continue;
          const doc = chatRowText(row.type, row.payload);
          if (!doc) continue;
          seen.run(row.chat_id);
          for (let at = 0; at < doc.text.length; at += 8_000) {
            const part = doc.text.slice(at, at + 8_000);
            if (part.trim()) add.run(part, row.chat_id, doc.role);
          }
        }
        move.run(cursor);
      })();
      await new Promise((resolve) => setImmediate(resolve)); // a first pass over a big store must not stall the server
    }
  }

  private async indexFile(f: { projectId: string; sessionId: string; file: string; size: number; mtimeMs: number }): Promise<void> {
    const old = this.db.prepare('SELECT * FROM search_files WHERE project_id = ? AND session_id = ?')
      .get(f.projectId, f.sessionId) as FileRow | undefined;
    if (old && old.size === f.size && old.mtime_ms === f.mtimeMs && old.offset === f.size) return;
    const replace = !!old && (f.size < old.offset || (f.size === old.size && f.mtimeMs !== old.mtime_ms));
    if (replace) {
      this.db.transaction(() => {
        this.db.prepare('DELETE FROM search_text WHERE project_id = ? AND session_id = ?').run(f.projectId, f.sessionId);
        this.db.prepare('DELETE FROM search_files WHERE project_id = ? AND session_id = ?').run(f.projectId, f.sessionId);
      })();
    } else if (old) {
      // The title/path summary is regenerated from the current file metadata.
      this.db.prepare("DELETE FROM search_text WHERE project_id = ? AND session_id = ? AND role = 'title'")
        .run(f.projectId, f.sessionId);
    }
    let offset = replace ? 0 : (old?.offset ?? 0);
    if (offset >= f.size) return;
    let cwd = replace ? null : (old?.cwd ?? null);
    let title = replace ? null : (old?.title ?? null);
    let lastPrompt = replace ? null : (old?.last_prompt ?? null);
    let pending = Buffer.alloc(0);
    let discarded = 0;
    let docs: Document[] = [];
    const save = () => {
      const batch = docs;
      docs = [];
      this.db.transaction(() => {
        for (const doc of batch) this.insert.run(doc.text, doc.projectId, doc.sessionId, doc.role);
        this.upsertFile.run({ project_id: f.projectId, session_id: f.sessionId,
          size: f.size, mtime_ms: f.mtimeMs, offset, cwd, title, last_prompt: lastPrompt });
      })();
    };
    const add = (role: Document['role'], text: string) => {
      // Splitting long messages keeps individual FTS rows and result snippets small.
      for (let at = 0; at < text.length; at += 8_000) {
        const part = text.slice(at, at + 8_000);
        if (part.trim()) docs.push({ projectId: f.projectId, sessionId: f.sessionId, role, text: part });
      }
    };
    const parse = (line: Buffer) => {
      // Tool output may be enormous; the search targets conversation text only.
      if (line.length > 4_000_000) return;
      let record: any;
      try { record = JSON.parse(line.toString('utf8')); } catch { return; }
      if (!cwd && typeof record.cwd === 'string') cwd = record.cwd;
      if (record.type === 'ai-title' && typeof record.aiTitle === 'string') title = record.aiTitle;
      if (record.type === 'last-prompt' && typeof record.lastPrompt === 'string') lastPrompt = record.lastPrompt;
      if (!['user', 'assistant'].includes(record.type) || record.isSidechain || record.isMeta || record.isSynthetic) return;
      const content = record.message?.content;
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
      for (const block of blocks) {
        if (block?.type !== 'text' || typeof block.text !== 'string') continue;
        if (record.type === 'user' && /^\s*</.test(block.text)) continue;
        if (record.type === 'user' && !lastPrompt) lastPrompt = block.text.replace(/\s+/g, ' ').slice(0, 160);
        add(record.type, block.text);
      }
    };
    // Byte offsets stop a growing transcript from being reread on every search.
    // Only newline-terminated records advance the offset; an unfinished final
    // write is retried when the CLI completes it.
    for await (const chunk of createReadStream(f.file, { start: offset, end: f.size - 1 })) {
      let bytes = chunk as Buffer;
      if (discarded) {
        const end = bytes.indexOf(10);
        if (end === -1) { discarded += bytes.length; continue; }
        offset += discarded + end + 1;
        discarded = 0;
        bytes = bytes.subarray(end + 1);
      }
      pending = Buffer.concat([pending, bytes]);
      let newline: number;
      while ((newline = pending.indexOf(10)) !== -1) {
        const line = pending.subarray(0, newline);
        parse(line);
        offset += newline + 1;
        pending = pending.subarray(newline + 1);
        if (docs.length >= 250) save();
      }
      if (pending.length > 4_000_000) {
        // Skip a pathological line without treating its later chunks as records.
        discarded = pending.length;
        pending = Buffer.alloc(0);
      }
    }
    if (title || lastPrompt || cwd) add('title', [title, lastPrompt, cwd].filter(Boolean).join(' '));
    save();
  }

  /** `keep`: drop hits before the 50-hit cap (work mode hides private folders — after the cap it could empty the list) */
  search(raw: string, keep?: (hit: { cwd: string | null; projectId: string }) => boolean): { indexing: boolean; progress: { done: number; total: number }; hits: SearchHit[] } {
    const words = raw.normalize('NFKC').match(/[\p{L}\p{N}_]+/gu)?.slice(0, 12) ?? [];
    this.refresh();
    if (!words.length) return { indexing: !!this.updating, progress: this.progress, hits: [] };
    const expression = words.map((word, i) => `"${word.replaceAll('"', '""')}"${i === words.length - 1 ? '*' : ''}`).join(' AND ');
    type Row = Omit<SearchHit, 'mtime' | 'snippet' | 'matchText' | 'chatId'> & { text: string; mtimeMs: number; score: number; chatId: string | null };
    const rows = this.db.prepare(`
      SELECT t.project_id AS projectId, t.session_id AS sessionId, t.role, t.text,
             f.cwd, f.title, f.last_prompt AS lastPrompt, f.mtime_ms AS mtimeMs, bm25(search_text) AS score
      FROM search_text AS t JOIN search_files AS f
        ON f.project_id = t.project_id AND f.session_id = t.session_id
      WHERE search_text MATCH ? ORDER BY score, f.mtime_ms DESC LIMIT 200
    `).all(expression) as Row[];
    // A console chat and its transcript are one conversation: the transcript hit is
    // pointed at the chat, and the chat's own rows only add what no transcript has.
    const chats = this.source?.chats() ?? [];
    const bySession = new Map<string, string>();
    for (const c of [...chats].sort((a, b) => a.updated_at - b.updated_at)) if (c.session_id) bySession.set(c.session_id, c.chat_id);
    for (const row of rows) row.chatId = bySession.get(row.sessionId) ?? null;
    if (chats.length) {
      const byId = new Map(chats.map((c) => [c.chat_id, c]));
      const own = this.db.prepare(
        'SELECT chat_id AS chatId, role, text, bm25(chat_text) AS score FROM chat_text WHERE chat_text MATCH ? ORDER BY score LIMIT 200',
      ).all(expression) as { chatId: string; role: string; text: string; score: number }[];
      for (const row of own) {
        const chat = byId.get(row.chatId);
        if (!chat) continue;
        rows.push({ projectId: '', sessionId: chat.session_id ?? '', role: row.role as SearchHit['role'], text: row.text,
          cwd: chat.cwd, title: chat.title, lastPrompt: null, mtimeMs: chat.updated_at, score: row.score, chatId: row.chatId });
      }
      // bm25: lower is better. A transcript hit wins a tie so its project id is kept.
      rows.sort((a, b) => a.score - b.score || Number(!a.projectId) - Number(!b.projectId) || b.mtimeMs - a.mtimeMs);
    }
    const seen = new Set<string>();
    const hits: SearchHit[] = [];
    for (const row of rows) {
      const key = row.chatId ? `chat/${row.chatId}` : `${row.projectId}/${row.sessionId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (keep && !keep({ cwd: row.cwd ?? null, projectId: row.projectId })) continue;
      const lowered = row.text.toLocaleLowerCase();
      const at = Math.max(0, lowered.indexOf(words[0].toLocaleLowerCase()));
      const start = Math.max(0, at - 70);
      const snippet = row.text.slice(start, Math.min(row.text.length, at + 150)).replace(/\s+/g, ' ').trim();
      hits.push({ projectId: row.projectId, sessionId: row.sessionId, cwd: row.cwd,
        title: row.title, lastPrompt: row.lastPrompt, mtime: new Date(row.mtimeMs).toISOString(),
        role: row.role as SearchHit['role'], snippet: `${start ? '…' : ''}${snippet}${at + 150 < row.text.length ? '…' : ''}`,
        matchText: row.text.slice(at, at + 80), chatId: row.chatId });
      if (hits.length >= 50) break;
    }
    return { indexing: !!this.updating, progress: this.progress, hits };
  }

  close(): void { this.db.close(); }
}

/** What a stored event contributes to the index: what the user typed, or the assistant's prose. */
function chatRowText(type: string, payload: string): { role: 'user' | 'assistant'; text: string } | null {
  let msg: any;
  try { msg = JSON.parse(payload); } catch { return null; }
  if (type === 'user_message') return typeof msg.text === 'string' ? { role: 'user', text: msg.text } : null;
  const event = msg.event;
  if (type !== 'sdk.assistant' || !event || event.parent_tool_use_id || event.message?.model === '<synthetic>') return null;
  const blocks: any[] = Array.isArray(event.message?.content) ? event.message.content : [];
  const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n');
  return text.trim() ? { role: 'assistant', text } : null;
}

let chatSearch: ChatSearchIndex | null = null;
/** `source` and `skipProjects` are taken on the first call only (index.ts, at startup). */
export function getChatSearch(source: ChatSource | null = null, skipProjects: string[] = []): ChatSearchIndex {
  return chatSearch ??= new ChatSearchIndex(
    path.join(config.claudeDir, 'projects'), path.join(config.confDir, 'chat-search.db'), source, skipProjects,
  );
}
