import { promises as fs, createReadStream } from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { config } from '../config.js';

export interface ProjectInfo {
  /** encoded directory name under ~/.claude/projects */
  id: string;
  /** real absolute path (from ~/.claude.json or the transcripts' own cwd field) */
  path: string | null;
  sessionCount: number;
  lastActivity: string | null;
}

export interface SessionSummary {
  id: string;
  projectId: string;
  title: string | null;
  lastPrompt: string | null;
  mtime: string;
  sizeBytes: number;
}

/** Subagent sidecar transcripts are not resumable sessions — never list them. */
function isSessionFile(f: string): boolean {
  return f.endsWith('.jsonl') && !f.startsWith('agent-');
}

function encodePath(p: string): string {
  return p.replace(/[^a-zA-Z0-9]/g, '-');
}

/**
 * The console's own project folder: every /api/ai run (news lanes, the briefing) has the
 * state folder as its cwd. Hundreds of one-shot sessions nobody resumes — not a project.
 */
export const OWN_PROJECT_ID = encodePath(config.confDir);

async function claudeJsonPathMap(): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const cj = JSON.parse(await fs.readFile(config.claudeJson, 'utf8'));
    for (const real of Object.keys(cj.projects ?? {})) map.set(encodePath(real), real);
  } catch {}
  return map;
}

/** Fallback real-path resolution: transcripts carry `cwd` on every conversation line. */
const cwdCache = new Map<string, string | null>();
async function cwdFromTranscripts(projectId: string, files: string[]): Promise<string | null> {
  if (cwdCache.has(projectId)) return cwdCache.get(projectId)!;
  let found: string | null = null;
  for (const f of files.slice(0, 3)) {
    const file = path.join(config.claudeDir, 'projects', projectId, f);
    try {
      const rl = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
      let n = 0;
      for await (const line of rl) {
        if (++n > 25) break;
        const m = line.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
        if (m) {
          found = JSON.parse(`"${m[1]}"`);
          break;
        }
      }
      rl.close();
    } catch {}
    if (found) break;
  }
  cwdCache.set(projectId, found);
  return found;
}

export async function listProjects(): Promise<ProjectInfo[]> {
  const root = path.join(config.claudeDir, 'projects');
  let dirs: string[] = [];
  try {
    dirs = (await fs.readdir(root, { withFileTypes: true }))
      .filter((d) => d.isDirectory() && d.name !== OWN_PROJECT_ID)
      .map((d) => d.name);
  } catch {
    return [];
  }
  const map = await claudeJsonPathMap();
  const out: ProjectInfo[] = [];
  for (const id of dirs) {
    const names = (await fs.readdir(path.join(root, id)).catch(() => [] as string[])).filter(isSessionFile);
    // An empty transcript is a session that never got a message: nothing to show and
    // nothing the CLI can resume ("No conversation found") — not a session at all.
    const files: string[] = [];
    let last: Date | null = null;
    for (const f of names) {
      const st = await fs.stat(path.join(root, id, f)).catch(() => null);
      if (!st || st.size === 0) continue;
      files.push(f);
      if (!last || st.mtime > last) last = st.mtime;
    }
    if (files.length === 0) continue;
    const real = map.get(id) ?? (await cwdFromTranscripts(id, files));
    out.push({ id, path: real, sessionCount: files.length, lastActivity: last?.toISOString() ?? null });
  }
  out.sort((a, b) => (b.lastActivity ?? '').localeCompare(a.lastActivity ?? ''));
  return out;
}

/** Where the CLI keeps the transcript of a session run from `cwd`; null for an id that is not one. */
export function transcriptPath(cwd: string, sessionId: string): string | null {
  if (!/^[a-zA-Z0-9-]+$/.test(sessionId)) return null;
  return path.join(config.claudeDir, 'projects', encodePath(cwd), `${sessionId}.jsonl`);
}

/** Whether the CLI can still resume this session from `cwd` — its transcript is on disk and not empty. */
export async function transcriptOnDisk(cwd: string, sessionId: string): Promise<boolean> {
  const file = transcriptPath(cwd, sessionId);
  if (!file) return false;
  const st = await fs.stat(file).catch(() => null);
  return !!st && st.size > 0;
}

/** title/lastPrompt scan with an mtime+size cache so the sidebar refresh is cheap. */
const metaCache = new Map<string, { mtimeMs: number; size: number; title: string | null; lastPrompt: string | null }>();

async function scanMeta(file: string, mtimeMs: number, size: number): Promise<{ title: string | null; lastPrompt: string | null }> {
  const hit = metaCache.get(file);
  if (hit && hit.mtimeMs === mtimeMs && hit.size === size) return hit;
  let title: string | null = null;
  let lastPrompt: string | null = null;
  try {
    const rl = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    for await (const line of rl) {
      if (line.length > 20000) continue;
      if (line.includes('"ai-title"')) {
        try {
          const o = JSON.parse(line);
          if (o.type === 'ai-title' && o.aiTitle) title = o.aiTitle;
        } catch {}
      } else if (line.includes('"last-prompt"')) {
        try {
          const o = JSON.parse(line);
          if (o.type === 'last-prompt' && o.lastPrompt) lastPrompt = o.lastPrompt;
        } catch {}
      }
    }
  } catch {}
  const entry = { mtimeMs, size, title, lastPrompt };
  metaCache.set(file, entry);
  return entry;
}

export async function listSessions(projectId: string): Promise<SessionSummary[]> {
  const dir = path.join(config.claudeDir, 'projects', projectId);
  const files = (await fs.readdir(dir).catch(() => [] as string[])).filter(isSessionFile);
  const out: SessionSummary[] = [];
  for (const f of files) {
    const full = path.join(dir, f);
    const st = await fs.stat(full).catch(() => null);
    if (!st || st.size === 0) continue; // never got a message — unresumable
    const meta =
      st.size < 30_000_000 ? await scanMeta(full, st.mtimeMs, st.size) : { title: null, lastPrompt: null };
    out.push({
      id: f.replace(/\.jsonl$/, ''),
      projectId,
      title: meta.title,
      lastPrompt: meta.lastPrompt,
      mtime: st.mtime.toISOString(),
      sizeBytes: st.size,
    });
  }
  out.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return out;
}

export interface TranscriptEntry {
  uuid: string;
  parentUuid: string | null;
  type: 'user' | 'assistant';
  timestamp: string | null;
  content: any[];
  isSidechain?: boolean;
  /** true for harness-generated lines (task notifications, meta) — render as system chips, not user bubbles */
  synthetic?: boolean;
}

/** Defensive read-only transcript parse: render user/assistant lines, skip everything unknown. */
export async function readTranscript(projectId: string, sessionId: string, limit = 2000): Promise<TranscriptEntry[]> {
  if (!/^[a-zA-Z0-9-]+$/.test(projectId) || !/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('bad id');
  const file = path.join(config.claudeDir, 'projects', projectId, sessionId + '.jsonl');
  const entries: TranscriptEntry[] = [];
  const rl = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type !== 'user' && o?.type !== 'assistant') continue;
    if (o.isSidechain) continue;
    const raw = o.message?.content;
    const content = typeof raw === 'string' ? [{ type: 'text', text: raw }] : Array.isArray(raw) ? raw : [];
    if (content.length === 0) continue;
    const firstText = content.find((b: any) => b.type === 'text')?.text ?? '';
    entries.push({
      uuid: o.uuid,
      parentUuid: o.parentUuid ?? null,
      type: o.type,
      timestamp: o.timestamp ?? null,
      content,
      synthetic: o.isMeta || o.isSynthetic || (o.type === 'user' && /^\s*</.test(firstText)) || undefined,
    });
    if (entries.length > limit * 2) entries.splice(0, entries.length - limit);
  }
  return entries.slice(-limit);
}

/** One row for the console's event store: the `events.type` column and the WS-shaped message. */
export interface ImportedEvent {
  type: 'user_message' | 'sdk.user' | 'sdk.assistant';
  msg: Record<string, unknown>;
}

/** Screenshots and other binary blocks are never rendered on replay — keep a marker, not the bytes. */
function slimToolResult(block: any): any {
  if (!Array.isArray(block?.content)) return block;
  return {
    ...block,
    content: block.content.map((b: any) => (b?.type === 'text' ? b : { type: 'text', text: `[${b?.type ?? 'block'}]` })),
  };
}

/**
 * A `~/.claude` transcript rewritten as the console's own replayable events, so a
 * chat resumed from the Projects browser or search owns its history from then on.
 *
 * The CLI deletes transcripts after `cleanupPeriodDays`; a chat whose only copy of
 * its past was that file reopened blank a month later. The shapes are exactly what
 * the live engine records (`chat.user_message`, `chat.event`), so replay, search
 * and the API fallback need nothing new.
 */
export async function transcriptAsEvents(
  projectId: string,
  sessionId: string,
  chatId: string,
  limit = 4000,
): Promise<ImportedEvent[]> {
  if (!/^[a-zA-Z0-9-]+$/.test(projectId) || !/^[a-zA-Z0-9-]+$/.test(sessionId)) throw new Error('bad id');
  const file = path.join(config.claudeDir, 'projects', projectId, sessionId + '.jsonl');
  await fs.access(file); // a missing transcript is the caller's 404, not an empty history
  const out: ImportedEvent[] = [];
  const sdk = (type: 'user' | 'assistant', message: Record<string, unknown>): ImportedEvent => ({
    type: `sdk.${type}`,
    msg: { type: 'chat.event', chatId, imported: true, event: { type, message, parent_tool_use_id: null } },
  });
  const rl = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if ((o?.type !== 'user' && o?.type !== 'assistant') || o.isSidechain) continue;
    const raw = o.message?.content;
    if (o.type === 'assistant') {
      const blocks = (Array.isArray(raw) ? raw : typeof raw === 'string' ? [{ type: 'text', text: raw }] : [])
        .filter((b: any) => b?.type === 'text' || b?.type === 'thinking' || b?.type === 'tool_use')
        .map((b: any) => (b.type === 'thinking' ? { type: 'thinking', thinking: b.thinking } : b));
      if (blocks.length)
        out.push(sdk('assistant', { id: o.message?.id ?? o.uuid, role: 'assistant', model: o.message?.model, content: blocks }));
    } else {
      const synthetic = !!(o.isMeta || o.isSynthetic || o.isCompactSummary);
      if (typeof raw === 'string') {
        if (!raw.trim()) continue;
        if (synthetic || /^\s*</.test(raw)) out.push(sdk('user', { role: 'user', content: raw }));
        else out.push({ type: 'user_message', msg: { type: 'chat.user_message', chatId, imported: true, text: raw } });
      } else if (Array.isArray(raw)) {
        const said: string[] = [];
        const harness: any[] = [];
        for (const b of raw) {
          if (b?.type === 'tool_result') harness.push(slimToolResult(b));
          else if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
            if (synthetic || /^\s*</.test(b.text)) harness.push(b);
            else said.push(b.text);
          }
        }
        if (harness.length) out.push(sdk('user', { role: 'user', content: harness }));
        if (said.length)
          out.push({ type: 'user_message', msg: { type: 'chat.user_message', chatId, imported: true, text: said.join('\n\n') } });
      }
    }
    if (out.length > limit * 2) out.splice(0, out.length - limit);
  }
  return out.slice(-limit);
}
