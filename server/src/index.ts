import Fastify from 'fastify';
import fastifyCompress from '@fastify/compress';
import fastifyCookie from '@fastify/cookie';
import fastifyMultipart from '@fastify/multipart';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { createWriteStream, promises as fs } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { config } from './config.js';
import { initAuth, registerAuthRoutes } from './auth.js';
import { broadcast, registerWs } from './ws.js';
import { listProjects, listSessions, readTranscript, transcriptAsEvents, transcriptOnDisk, OWN_PROJECT_ID } from './sessions/store.js';
import { getChatSearch } from './sessions/search.js';
import { chatEngine } from './chat/engine.js';
import { cancelFallback, fallbackChatIds, fallbackInfo } from './chat/fallback.js';
import { storedTurns } from './chat/history.js';
import { ForkError, forkChat, forkStartParams, type ForkKind } from './chat/fork.js';
import { isPrivatePath, isPrivateProjectId, workScope } from './lib/privacy.js';
import { registerWorkspaceRoutes } from './workspaces.js';
import { registerFileFindRoutes } from './filefind.js';
import { registerWorkspaceSetupRoutes } from './configcenter/workspace.js';
import { registerGitRoutes } from './git.js';
import { installCodeUpgrade, registerVSCodeRoutes } from './vscode/routes.js';
import { vscode } from './vscode/manager.js';
import { ptyManager } from './pty/manager.js';
import { registerConfigRoutes } from './configcenter/routes.js';
import { fileRoots, registerFileRoutes, safePath } from './fileview.js';
import { registerSettingsRoutes } from './settings.js';
import { registerAiRoutes } from './ai.js';
import { registerPlannerRoutes } from './planner.js';
import { registerBriefingRoutes, startBriefingScheduler } from './briefing.js';
import { registerNewsRoutes, startNewsScheduler } from './news.js';
import { registerCalendarRoutes, startCalendarSync } from './calendarsync.js';
import { startWatcher } from './watcher.js';
import { runMaintenanceNow, startMaintenanceScheduler, storageReport } from './maintenance.js';
import {
  listChats, getChat, chatEvents, deleteChat, setChatMeta, chatHasConversation, importEvents,
  chatIndexRows, conversationRowsAfter, type ChatRow,
} from './db.js';

const app = Fastify({ logger: { level: 'info' } });

// Everything this server sends is highly compressible — event replays are JSON,
// the SPA is JS/CSS — and the client it is sending to is often a phone on cellular.
// gzip turns a multi-megabyte replay into a few hundred KB.
await app.register(fastifyCompress, { global: true, threshold: 1024, encodings: ['br', 'gzip', 'deflate'] });
await app.register(fastifyCookie);
await app.register(fastifyMultipart, { limits: { fileSize: 200 * 1024 * 1024, files: 10 } });
await app.register(fastifyRateLimit, { global: false });
await app.register(fastifyWebsocket, { options: { maxPayload: 10 * 1024 * 1024 } });

await initAuth();
registerAuthRoutes(app);
registerWs(app);
registerConfigRoutes(app);
registerFileRoutes(app);
registerWorkspaceRoutes(app);
// the Code tab: VS Code's own serve-web, passed through under /_vscode behind the login
await registerVSCodeRoutes(app, broadcast);
registerFileFindRoutes(app);
registerWorkspaceSetupRoutes(app);
registerGitRoutes(app);
registerSettingsRoutes(app);
registerAiRoutes(app);
registerPlannerRoutes(app);
registerBriefingRoutes(app);
startBriefingScheduler();
// the collector is scheduled before the briefing; the briefing waits for it
registerNewsRoutes(app);
startNewsScheduler();
registerCalendarRoutes(app);
startCalendarSync();
// monthly housekeeping of ~/.config/claude-console: no model calls, nothing deleted
startMaintenanceScheduler();

// ---- persisted console chats (SQLite event store) ----
/**
 * `transcript` says what the next message will do: 'present' resumes the real Claude
 * Code session, 'missing' means the CLI has deleted it and the chat continues in a
 * fresh session from the history stored here, null means it never had a session.
 */
async function withTranscript(row: ChatRow): Promise<ChatRow & { transcript: 'present' | 'missing' | null }> {
  const transcript = row.session_id ? ((await transcriptOnDisk(row.cwd, row.session_id)) ? 'present' : 'missing') : null;
  return { ...row, transcript };
}

// `limit`/`offset` page the list (the sidebar asks for one row more than it shows, to
// know whether there is another page); `archived=1` is the separate archived list.
app.get('/api/chats', async (req) => {
  const q = req.query as { limit?: string; offset?: string; archived?: string; under?: string };
  const limit = Math.min(500, Math.max(1, parseInt(q.limit ?? '', 10) || 30));
  const offset = Math.max(0, parseInt(q.offset ?? '', 10) || 0);
  // work mode: chats in the private folders never reach the list
  const exclude = workScope(req.query) ? config.privateFolders : [];
  // a workspace: only chats in that folder or under it (a prefix filter, not access control)
  const under = typeof q.under === 'string' && q.under.startsWith('/') ? q.under.replace(/\/+$/, '') || null : null;
  return Promise.all(listChats(limit, offset, q.archived === '1', exclude, under).map(withTranscript));
});

app.get('/api/chats/:chatId', async (req, reply) => {
  const row = getChat((req.params as { chatId: string }).chatId);
  return row ? withTranscript(row) : reply.code(404).send({ error: 'no such chat' });
});

// The conversation as Markdown: what was said, without tool calls — the same text the
// API fallback and a restored session are given.
app.get('/api/chats/:chatId/export', async (req, reply) => {
  const row = getChat((req.params as { chatId: string }).chatId);
  if (!row) return reply.code(404).send({ error: 'no such chat' });
  const title = (row.title ?? '').trim() || 'Untitled chat';
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const lines = [`# ${title}`, '', `Control Cabin chat in \`${row.cwd}\`, last active ${day(row.updated_at)}. Exported ${day(Date.now())}; tool calls and their output are not included.`];
  for (const turn of storedTurns(row.chat_id)) lines.push('', `## ${turn.role === 'user' ? 'You' : 'Claude'}`, '', turn.content.trim());
  const name = title.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).toLowerCase() || 'chat';
  return reply
    .header('Content-Disposition', `attachment; filename="${name}.md"`)
    .type('text/markdown; charset=utf-8')
    .send(lines.join('\n') + '\n');
});

// Replay. The stored payloads are already JSON objects, so parsing each one only to
// have Fastify serialize it straight back doubles the cost of the biggest response
// this server sends. Splice the row id into the stored text instead and ship it raw.
app.get('/api/chats/:chatId/events', async (req, reply) => {
  const { chatId } = req.params as { chatId: string };
  const after = Number((req.query as { after?: string }).after ?? 0);
  const rows = chatEvents(chatId, after);
  const parts = rows.map((r) => (r.payload.length > 2 ? `{"id":${r.id},${r.payload.slice(1)}` : `{"id":${r.id}}`));
  return reply.type('application/json; charset=utf-8').send(`[${parts.join(',')}]`);
});

// A chat resumed from the Projects browser or search starts with no rows of its own:
// copy the session's transcript into the event store once, so its history replays
// like any other chat's and survives the CLI's transcript cleanup.
app.post('/api/chats/:chatId/import', async (req, reply) => {
  const { chatId } = req.params as { chatId: string };
  const { projectId, sessionId } = (req.body ?? {}) as { projectId?: string; sessionId?: string };
  const ok = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9-]+$/.test(v);
  if (!/^c[0-9]+-[0-9]+$/.test(chatId) || !ok(projectId) || !ok(sessionId)) return reply.code(400).send({ error: 'bad id' });
  if (chatHasConversation(chatId)) return { imported: 0, existing: true };
  let events;
  try {
    events = await transcriptAsEvents(projectId, sessionId, chatId);
  } catch {
    return reply.code(404).send({ error: 'transcript is no longer on disk' });
  }
  return { imported: importEvents(chatId, events), existing: false };
});

// Branch a chat: a new chat with the history up to the end of the turn holding
// `afterMessageId` (null = before the first message), on the source session forked at
// that turn. Regenerate, edit-and-resend and "branch from here" are all this call;
// the source chat is never changed. The branch's session starts now so its composer
// gets the model list and slash commands like any new chat.
app.post('/api/chats/:chatId/fork', async (req, reply) => {
  const { chatId } = req.params as { chatId: string };
  const body = (req.body ?? {}) as { afterMessageId?: unknown; kind?: unknown };
  const after = body.afterMessageId ?? null;
  const kind: ForkKind = body.kind === 'edit' || body.kind === 'retry' ? body.kind : 'branch';
  if (!/^c[0-9]+-[0-9]+$/.test(chatId) || (after !== null && (typeof after !== 'string' || !/^[\w-]{1,200}$/.test(after))))
    return reply.code(400).send({ error: 'bad id' });
  const busy = !!chatEngine.maybe(chatId)?.busy || fallbackChatIds().includes(chatId);
  try {
    const fork = await forkChat(chatId, after, kind, busy);
    const chat = fork.chat;
    try {
      chatEngine.start(
        {
          chatId: fork.chatId,
          cwd: chat.cwd,
          model: typeof chat.model === 'string' ? chat.model : undefined,
          permissionMode: typeof chat.permission_mode === 'string' ? chat.permission_mode : undefined,
          effort: typeof chat.effort === 'string' ? chat.effort : undefined,
          ...forkStartParams(fork.marker),
        },
        broadcast,
      );
    } catch (e) {
      // the branch exists either way; its first message retries the start and shows why
      req.log.warn({ err: e, chatId: fork.chatId }, 'branch created but its session did not start');
    }
    return withTranscript(getChat(fork.chatId) ?? chat);
  } catch (e) {
    if (e instanceof ForkError) return reply.code(e.status).send({ error: e.message });
    throw e;
  }
});

// Deleting is final: the live engine session (if any) dies first so nothing keeps
// writing, then chat + events go, then every open tab is told to drop the chat.
app.delete('/api/chats/:chatId', async (req) => {
  const { chatId } = req.params as { chatId: string };
  chatEngine.forget(chatId);
  cancelFallback(chatId); // a paid answer for a chat that is gone is money for nothing
  const { deleted } = deleteChat(chatId);
  broadcast({ type: 'chat.deleted', chatId });
  return { ok: true, deleted };
});

app.patch('/api/chats/:chatId', async (req) => {
  const { chatId } = req.params as { chatId: string };
  const { title, pinned, archived } = (req.body ?? {}) as { title?: string; pinned?: boolean; archived?: boolean };
  setChatMeta(chatId, {
    title: typeof title === 'string' ? title : undefined,
    pinned: typeof pinned === 'boolean' ? pinned : undefined,
    archived: typeof archived === 'boolean' ? archived : undefined,
  });
  return { ok: true };
});

// ---- sessions / projects ----
// Search covers the transcripts in ~/.claude AND the console's own event store (a chat
// whose transcript the CLI deleted exists nowhere else); the console's one-shot AI runs
// are not conversations and stay out of it.
const search = getChatSearch({ rowsAfter: conversationRowsAfter, chats: chatIndexRows }, [OWN_PROJECT_ID]);
app.get('/api/chat-search', async (req, reply) => {
  const q = (req.query as { q?: string }).q?.trim() ?? '';
  if (q.length > 120) return reply.code(400).send({ error: 'query is too long' });
  // work mode drops private folders inside the search, before its 50-hit cap
  const keep = workScope(req.query) ? (h: { cwd: string | null; projectId: string }) => !(h.cwd ? isPrivatePath(h.cwd) : isPrivateProjectId(h.projectId)) : undefined;
  return search.search(q, keep);
});

// ---- storage (Config → Storage) ----
app.get('/api/storage', async (req) => storageReport((req.query as { fresh?: string }).fresh === '1'));
app.post('/api/maintenance/run', async (_req, reply) => {
  const r = runMaintenanceNow();
  return r.started ? { ok: true } : reply.code(409).send({ error: r.reason });
});

app.get('/api/projects', async (req) => {
  const all = await listProjects();
  return workScope(req.query) ? all.filter((p) => !(p.path ? isPrivatePath(p.path) : isPrivateProjectId(p.id))) : all;
});

app.get('/api/projects/:id/sessions', async (req) => {
  const { id } = req.params as { id: string };
  if (!/^[a-zA-Z0-9-]+$/.test(id)) throw new Error('bad id');
  return listSessions(id);
});

app.get('/api/projects/:id/sessions/:sid/transcript', async (req) => {
  const { id, sid } = req.params as { id: string; sid: string };
  return readTranscript(id, sid);
});

// Transcript lookup by session id + cwd — the hydration fallback for console chats
// whose events predate the SQLite store (no migration needed; ~/.claude is canonical).
app.get('/api/transcript', async (req, reply) => {
  const { session, cwd } = req.query as { session?: string; cwd?: string };
  if (!session || !/^[a-zA-Z0-9-]+$/.test(session) || !cwd) return reply.code(400).send({ error: 'session and cwd required' });
  const projectId = cwd.replace(/[^a-zA-Z0-9]/g, '-'); // the CLI's own encoding
  try {
    return await readTranscript(projectId, session);
  } catch {
    return reply.code(404).send({ error: 'transcript not found' });
  }
});

// ---- file uploads (paste/attach in chat) → config paths.uploads_dir, referenced by path ----
const uploadsDir = config.uploadsDir;

app.post('/api/upload', async (req, reply) => {
  await fs.mkdir(uploadsDir, { recursive: true });
  const saved: { path: string; name: string; size: number }[] = [];
  for await (const part of (req as any).files()) {
    const clean = String(part.filename ?? 'file')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(-80) || 'file';
    const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
    const dest = path.join(uploadsDir, `${stamp}_${clean}`);
    await pipeline(part.file, createWriteStream(dest));
    const st = await fs.stat(dest);
    saved.push({ path: dest, name: clean, size: st.size });
  }
  if (saved.length === 0) return reply.code(400).send({ error: 'no files' });
  return { files: saved };
});

// Directory browser for the new-session dialog (read-only, inside the configured
// roots — $HOME plus `[paths] extra_file_roots`, so /tmp is browsable too).
app.get('/api/fs/dirs', async (req, reply) => {
  const q = (req.query as { path?: string }).path ?? config.home;
  let abs: string;
  try {
    abs = await safePath(q);
  } catch (e: unknown) {
    return reply.code(400).send({ error: e instanceof Error ? e.message : String(e) });
  }
  const roots = await fileRoots();
  const entries = await fs.readdir(abs, { withFileTypes: true }).catch(() => []);
  return {
    path: abs,
    // ".." stops at whichever root this path belongs to
    parent: roots.includes(abs) ? null : path.dirname(abs),
    roots,
    dirs: entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort(),
  };
});

// version info for the Settings → About card (claude CLI version cached at boot)
import { execFile as _execFile } from 'node:child_process';
import { promisify as _promisify } from 'node:util';
let claudeVersion = 'unknown';
let claudeVersionAt = 0;
/** The CLI updates itself, so the version is re-read at most every 10 minutes when asked. */
function refreshClaudeVersion(): void {
  if (Date.now() - claudeVersionAt < 600_000) return;
  claudeVersionAt = Date.now();
  void _promisify(_execFile)(config.claudeBin, ['--version'], { timeout: 15000 })
    .then((r) => (claudeVersion = r.stdout.trim()))
    .catch(() => {});
}
refreshClaudeVersion();
const appVersion = await fs
  .readFile(new URL('../package.json', import.meta.url), 'utf8')
  .then((s) => JSON.parse(s).version as string)
  .catch(() => '0.0.0');
// The Agent SDK is pinned to the CLI's version (0.3.N ↔ 2.1.N). The CLI updates itself, so
// the client compares the two and says when the console's SDK has fallen behind.
// (read from disk: the package's `exports` map forbids resolving its package.json)
async function readSdkVersion(): Promise<string> {
  for (const rel of ['../node_modules/@anthropic-ai/claude-agent-sdk/package.json', '../../node_modules/@anthropic-ai/claude-agent-sdk/package.json']) {
    try {
      return JSON.parse(await fs.readFile(new URL(rel, import.meta.url), 'utf8')).version as string;
    } catch {
      /* not hoisted there — try the next */
    }
  }
  return 'unknown';
}
const sdkVersion = await readSdkVersion();

app.get('/api/status', async () => (refreshClaudeVersion(), {
  ok: true,
  novncUrl: config.novncUrl || null,
  desktopUrl: config.desktopNovncUrl || null,
  home: config.home,
  // the client needs both to stop guessing: which roots it may open files from,
  // and what a brand-new chat should start with (model / permission mode / effort)
  fileRoots: await fileRoots(),
  chatDefaults: config.chatDefaults,
  // what work mode hides — the client filters its own open chats with it too
  privateFolders: config.privateFolders,
  // the Code tab: shown when VS Code's `code` command exists here
  vscode: { enabled: config.vscode.enabled, available: vscode.available },
  // whether to offer "Continue with API" at all (key set + worker installed)
  fallback: fallbackInfo(),
  appVersion,
  claudeVersion,
  sdkVersion,
}));

// ---- static frontend (SPA) ----
// wildcard serving resolves files at request time, so new hashed bundles from a
// web-only rebuild work without restarting the server
await app.register(fastifyStatic, { root: config.webDist });
app.setNotFoundHandler((req, reply) => {
  if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not found' });
  return (reply as any).sendFile('index.html');
});

const stop = () => {
  chatEngine.closeAll();
  ptyManager.closeAll();
  vscode.stop();
  // a socket that never finishes closing must not hold a restart hostage
  setTimeout(() => process.exit(0), 5000).unref();
  void app.close().then(() => process.exit(0));
};
// A restart used to cut off whatever answer was being written. Now a chat that is
// mid-turn gets `[server] drain_seconds` to finish; the server keeps serving meanwhile.
// A second signal stops at once.
let draining = false;
const shutdown = () => {
  const busy = () => chatEngine.busyCount() + fallbackChatIds().length;
  if (draining || config.drainSeconds === 0 || busy() === 0) return stop();
  draining = true;
  const deadline = Date.now() + config.drainSeconds * 1000;
  console.log(`[shutdown] ${busy()} chat turn(s) in flight — waiting up to ${config.drainSeconds}s`);
  broadcast({ type: 'server.draining', seconds: config.drainSeconds });
  const timer = setInterval(() => {
    if (busy() > 0 && Date.now() < deadline) return;
    clearInterval(timer);
    stop();
  }, 500);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

startWatcher();
// /_vscode WebSocket upgrades go to VS Code; the rest still reach @fastify/websocket (registered by now)
await app.ready();
installCodeUpgrade(app.server);
await app.listen({ host: config.host, port: config.port });
// The localhost entrance: a byte-for-byte TCP relay to the main listener (HTTP and
// WebSockets alike), bound to loopback so only this machine reaches it.
if (config.alsoLocalhost && config.host !== '127.0.0.1' && config.host !== 'localhost') {
  const { createServer, connect } = await import('node:net');
  createServer((client) => {
    const upstream = connect(config.port, config.host);
    client.pipe(upstream).pipe(client);
    const drop = () => (client.destroy(), upstream.destroy());
    client.on('error', drop);
    upstream.on('error', drop);
  })
    .on('error', (e) => console.error('[server] localhost entrance not started:', e.message))
    .listen(config.port, '127.0.0.1', () => console.log(`also on http://localhost:${config.port} (this machine only)`));
}
console.log(`claude-console listening on http://${config.host}:${config.port}`);
