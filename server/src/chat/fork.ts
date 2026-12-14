import { createReadStream, existsSync } from 'node:fs';
import readline from 'node:readline';
import * as store from '../db.js';
import { transcriptPath } from '../sessions/store.js';

/**
 * Branching a chat: a NEW chat that holds the source chat's history up to the end of
 * one turn, and whose Claude Code session is the source session forked at that turn
 * (`forkSession` + `resumeSessionAt`). The source chat is never touched — regenerate,
 * edit-and-resend and "branch from here" are all this one operation, so no client
 * (web, iOS) ever has to cope with history that shrinks under it.
 *
 * The cut is always a turn boundary: everything before the next `user_message` after
 * the anchor message. The anchor is an Anthropic message id (`msg_…`), which the web
 * client already has in every assistant item's key.
 */

export type ForkKind = 'branch' | 'edit' | 'retry';

/** Persisted as the new chat's last copied row: the UI chip, and the pending fork itself. */
export interface ForkMarker {
  type: 'chat.forked';
  chatId: string;
  from: string;
  fromTitle: string;
  kind: ForkKind;
  /** The session to branch, and the transcript entry it stops at. Absent: the CLI
   *  cannot branch it (transcript gone, an API-fallback answer, …) — the chat starts a
   *  fresh session that is handed the copied history as text instead. */
  resume?: string;
  resumeAt?: string;
}

/** The copied rows are what replay and the stored-history readers need — never the
 *  lifecycle rows: a copied `chat.started` would hand the client the SOURCE session
 *  id, and its next message would resume (and write into) the source session. */
const COPIED = new Set(['user_message', 'sdk.assistant', 'sdk.user', 'sdk.result']);

export class ForkError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface AssistantRow {
  id: number;
  messageId: string;
  uuid?: string;
  sessionId?: string;
}

function topLevelAssistant(row: { id: number; payload: string }): AssistantRow | null {
  try {
    const ev = JSON.parse(row.payload)?.event;
    if (!ev || ev.type !== 'assistant' || ev.parent_tool_use_id || typeof ev.message?.id !== 'string') return null;
    return {
      id: row.id,
      messageId: ev.message.id,
      uuid: typeof ev.uuid === 'string' ? ev.uuid : undefined,
      sessionId: typeof ev.session_id === 'string' ? ev.session_id : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * The uuid of the last top-level transcript entry of API message `messageId` — but only
 * if the CLI can still resume at it. A session loads ONE chain: parentUuid links from its
 * newest message back to a root. Auto-compaction starts a new chain at a
 * `compact_boundary` (parentUuid null), so a message from before it is still in the file
 * yet unreachable, and `--resume-session-at` fails with "No message found with
 * message.uuid". Null in that case too — the caller falls back to stored history as text.
 */
async function resumableEntry(file: string, messageId: string): Promise<string | null> {
  let found: string | null = null;
  let leaf: string | null = null;
  const parent = new Map<string, string | null>();
  const rl = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"uuid"')) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue; // a torn last line while the CLI is writing
    }
    if (typeof o?.uuid !== 'string' || o.isSidechain) continue;
    parent.set(o.uuid, typeof o.parentUuid === 'string' ? o.parentUuid : null);
    if (o.type === 'user' || o.type === 'assistant') leaf = o.uuid;
    if (o.type === 'assistant' && o.message?.id === messageId) found = o.uuid;
  }
  if (!found) return null;
  for (let n: string | null = leaf, hops = 0; n && hops < 1_000_000; n = parent.get(n) ?? null, hops++) {
    if (n === found) return found;
  }
  return null;
}

/**
 * Which session on disk holds this assistant message, and its entry there. Live rows
 * name their session; imported ones only carry the API message id, so every session
 * this chat ever ran on is a candidate (a stale resume restarts a chat on a new one).
 */
async function resumePoint(chat: store.ChatRow, anchor: AssistantRow): Promise<{ resume: string; resumeAt: string } | null> {
  const candidates: string[] = [];
  const add = (s: unknown) => typeof s === 'string' && s && !candidates.includes(s) && candidates.push(s);
  add(anchor.sessionId);
  const started = store
    .rawDb()
    .prepare("SELECT payload FROM events WHERE chat_id = ? AND type = 'chat.started' AND id <= ? ORDER BY id DESC")
    .all(chat.chat_id, anchor.id) as { payload: string }[];
  for (const r of started) {
    try {
      add(JSON.parse(r.payload)?.sessionId);
    } catch {}
  }
  add(chat.session_id);
  for (const sessionId of candidates) {
    const file = transcriptPath(chat.cwd, sessionId);
    if (!file || !existsSync(file)) continue;
    const uuid = await resumableEntry(file, anchor.messageId);
    if (uuid) return { resume: sessionId, resumeAt: uuid };
  }
  return null;
}

function newChatId(): string {
  for (;;) {
    const id = `c${Date.now()}-${100000 + Math.floor(Math.random() * 900000)}`;
    if (!store.chatExists(id)) return id;
  }
}

function forkTitle(title: string | null, kind: ForkKind): string {
  const base = (title ?? '').replace(/ \((branch|edit|retry)\)$/, '').trim() || 'Untitled chat';
  return `${base.slice(0, 100)} (${kind})`;
}

/**
 * Create the branch. `afterMessageId` null branches from before the first message (an
 * edit of the opening prompt): an empty chat in the same folder with the same settings.
 * `busy` = the source chat has a turn in flight; its last turn cannot be cut yet.
 */
export async function forkChat(
  sourceId: string,
  afterMessageId: string | null,
  kind: ForkKind,
  busy: boolean,
): Promise<{ chatId: string; marker: ForkMarker; chat: store.ChatRow }> {
  const src = store.getChat(sourceId);
  if (!src) throw new ForkError(404, 'no such chat');
  const db = store.rawDb();

  let cutBefore: number | null = 0; // copy rows with id < cutBefore; null = every row
  let anchor: AssistantRow | null = null;
  if (afterMessageId) {
    // `instr` narrows the scan to rows that mention the id; parsing decides
    const hits = db
      .prepare("SELECT id, payload FROM events WHERE chat_id = ? AND type = 'sdk.assistant' AND instr(payload, ?) > 0 ORDER BY id")
      .all(sourceId, afterMessageId) as { id: number; payload: string }[];
    const at = hits.map(topLevelAssistant).find((a) => a?.messageId === afterMessageId);
    if (!at) throw new ForkError(404, 'That message is not in this chat’s stored history, so it cannot be branched from.');
    const next = db
      .prepare("SELECT MIN(id) AS id FROM events WHERE chat_id = ? AND type = 'user_message' AND id > ?")
      .get(sourceId, at.id) as { id: number | null };
    if (next.id === null && busy) throw new ForkError(409, 'Wait for this answer to finish before branching from it.');
    cutBefore = next.id;
    // the turn's LAST top-level assistant row is where the branch's session stops
    const tail = (
      next.id === null
        ? db
            .prepare("SELECT id, payload FROM events WHERE chat_id = ? AND type = 'sdk.assistant' AND id >= ? ORDER BY id DESC")
            .all(sourceId, at.id)
        : db
            .prepare("SELECT id, payload FROM events WHERE chat_id = ? AND type = 'sdk.assistant' AND id >= ? AND id < ? ORDER BY id DESC")
            .all(sourceId, at.id, next.id)
    ) as { id: number; payload: string }[];
    for (const r of tail) {
      anchor = topLevelAssistant(r);
      if (anchor) break;
    }
  }

  // Pin the copy's upper bound NOW: resumePoint() reads transcripts (async), and a
  // message sent to the source meanwhile must not land in the branch.
  const maxNow = (db.prepare('SELECT MAX(id) AS id FROM events WHERE chat_id = ?').get(sourceId) as { id: number | null }).id ?? 0;
  const point = anchor ? await resumePoint(src, anchor) : null;
  const chatId = newChatId();
  const title = forkTitle(src.title, kind);
  const marker: ForkMarker = {
    type: 'chat.forked',
    chatId,
    from: sourceId,
    fromTitle: (src.title ?? '').trim() || 'Untitled chat',
    kind,
    ...(point ?? {}),
  };

  const rows = db
    .prepare('SELECT type, payload FROM events WHERE chat_id = ? AND id < ? AND id <= ? ORDER BY id')
    .all(sourceId, cutBefore ?? Number.MAX_SAFE_INTEGER, maxNow) as { type: string; payload: string }[];

  const now = Date.now();
  const insert = db.prepare('INSERT INTO events (chat_id, ts, type, payload) VALUES (?, ?, ?, ?)');
  db.transaction(() => {
    db.prepare(
      `INSERT INTO chats (chat_id, session_id, cwd, title, model, permission_mode, effort, status, auto_title, created_at, updated_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, 'idle', 0, ?, ?)`,
    ).run(chatId, src.cwd, title, src.model ?? null, src.permission_mode ?? null, src.effort ?? null, now, now);
    for (const r of rows) {
      if (!COPIED.has(r.type)) continue;
      let msg: any;
      try {
        msg = JSON.parse(r.payload);
      } catch {
        continue;
      }
      // every row routes by its chatId on replay — a stale one would paint the source chat
      msg.chatId = chatId;
      // the cost was paid by the source chat; a branch starts at zero
      if (msg.event?.type === 'result') {
        msg.event.total_cost_usd = 0;
        if ('cost_delta_usd' in msg.event) msg.event.cost_delta_usd = 0;
      }
      insert.run(chatId, now, r.type, JSON.stringify(msg));
    }
    insert.run(chatId, now, 'chat.forked', JSON.stringify(marker));
  })();

  return { chatId, marker, chat: store.getChat(chatId)! };
}

/**
 * A branch that has not yet sent its first message has no session of its own: a
 * respawn must fork the source again, never resume it plainly. Null once the branch
 * has a session (or for any chat that is not a branch).
 */
export function pendingFork(chatId: string): ForkMarker | null {
  const chat = store.getChat(chatId);
  if (!chat || chat.session_id) return null;
  const row = store
    .rawDb()
    .prepare("SELECT payload FROM events WHERE chat_id = ? AND type = 'chat.forked' ORDER BY id DESC LIMIT 1")
    .get(chatId) as { payload: string } | undefined;
  if (!row) return null;
  try {
    return JSON.parse(row.payload) as ForkMarker;
  } catch {
    return null;
  }
}

/** Start params for a branch's (re)spawn, from its marker. */
export function forkStartParams(marker: ForkMarker): {
  resume?: string;
  forkSession?: boolean;
  resumeSessionAt?: string;
  restoreContext?: boolean;
} {
  if (marker.resume && marker.resumeAt) return { resume: marker.resume, forkSession: true, resumeSessionAt: marker.resumeAt };
  // Nothing on disk to branch from: a fresh session given the copied history as text.
  // A branch from before the first message has no history at all — just a fresh session.
  return store.chatHasConversation(marker.chatId) ? { restoreContext: true } : {};
}
