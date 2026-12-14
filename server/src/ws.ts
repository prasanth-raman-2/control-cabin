import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { chatEngine } from './chat/engine.js';
import { ptyManager } from './pty/manager.js';
import { isAuthed, isSameOrigin } from './auth.js';
import { handleFileWatch, cleanupFileWatchers } from './fileview.js';
import { getChat, setChatSettings } from './db.js';
import { cancelFallback, fallbackChatIds, runFallback } from './chat/fallback.js';
import { forkStartParams, pendingFork } from './chat/fork.js';

/** All authed sockets. Single-user app: chat/config events broadcast to every socket;
 *  pty output goes only to the socket that opened the pty. */
const sockets = new Set<WebSocket>();

export function broadcast(msg: Record<string, unknown>): void {
  const s = JSON.stringify(msg);
  for (const ws of sockets) if (ws.readyState === ws.OPEN) ws.send(s);
}

/**
 * The chat's live engine session — started on the spot when it died (crash, restart)
 * and the client knows its cwd and session id: the self-heal every chat.send relies on.
 */
/** A chat's stored setting; undefined (→ console default) when the row has none. */
function rowSetting(chatId: string, col: 'model' | 'permission_mode' | 'effort'): string | undefined {
  const v = getChat(chatId)?.[col];
  return typeof v === 'string' && v ? v : undefined;
}

function liveSession(m: any) {
  let s = chatEngine.maybe(m.chatId);
  if (!s && m.cwd) {
    // a branch's first message (after a server restart) still forks its source
    const fork = m.resume ? null : pendingFork(m.chatId);
    chatEngine.start(
      {
        chatId: m.chatId,
        cwd: m.cwd,
        resume: m.resume || undefined,
        ...(fork ? forkStartParams(fork) : {}),
        // the client's value, else this process's memory, else what the chat last ran with
        // (the DB row) — only then the console default. A server restart empties the
        // memory, and falling straight to the default turned a "manual (ask)" chat into
        // bypass on its next message.
        model: m.model ?? chatEngine.lastParams(m.chatId)?.model ?? rowSetting(m.chatId, 'model'),
        permissionMode: m.permissionMode ?? chatEngine.lastParams(m.chatId)?.permissionMode ?? rowSetting(m.chatId, 'permission_mode'),
        // '' is meaningful here ("no --effort"), so only a missing key falls
        // back to the console default
        effort: m.effort ?? chatEngine.lastParams(m.chatId)?.effort ?? rowSetting(m.chatId, 'effort'),
      },
      broadcast,
    );
    s = chatEngine.maybe(m.chatId);
  }
  if (!s) throw new Error(`no running chat ${m.chatId}`);
  return s;
}

export function registerWs(app: FastifyInstance): void {
  app.get('/api/ws', { websocket: true }, (socket, req) => {
    if (!isSameOrigin(req.headers)) {
      // another page in the user's browser, riding the cookie — see isSameOrigin
      socket.close(4403, 'forbidden origin');
      return;
    }
    if (!isAuthed(req as any)) {
      socket.close(4401, 'unauthorized');
      return;
    }
    sockets.add(socket);
    const ptysOwned = new Set<string>();
    const send = (msg: Record<string, unknown>) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
    };

    socket.on('message', async (raw: Buffer) => {
      let m: any;
      try {
        m = JSON.parse(raw.toString());
      } catch {
        return send({ type: 'error', error: 'bad json' });
      }
      try {
        switch (m.type) {
          // ---- chat ----
          case 'chat.start':
            chatEngine.start(
              {
                chatId: m.chatId,
                cwd: m.cwd,
                resume: m.resume,
                forkSession: m.forkSession,
                model: m.model,
                permissionMode: m.permissionMode,
                effort: m.effort,
              },
              broadcast,
            );
            break;
          case 'chat.send': {
            const s = liveSession(m);
            const uuid = s.send(String(m.text ?? ''));
            // not persisted (the user_message row already holds it): lets open clients
            // offer "Restore files" on a message they just sent, before any reload
            broadcast({ type: 'chat.user_ack', chatId: m.chatId, uuid, text: String(m.text ?? '') });
            break;
          }
          case 'chat.mcp_status':
          case 'chat.mcp_reconnect': {
            const s = liveSession(m);
            try {
              if (m.type === 'chat.mcp_reconnect') await s.reconnectMcp(String(m.name ?? ''));
              send({ type: 'chat.mcp_status', chatId: m.chatId, servers: await s.mcpStatus() });
            } catch (e: any) {
              send({ type: 'chat.mcp_status', chatId: m.chatId, servers: null, error: String(e?.message ?? e) });
            }
            break;
          }
          case 'chat.rewind_files': {
            // Restore files to before a message — a control request, so it works on a
            // session that was just (re)started and has not answered anything yet.
            const s = liveSession(m);
            try {
              const r = await s.rewindFiles(String(m.uuid ?? ''), !!m.dryRun);
              send({ type: 'chat.rewind_result', chatId: m.chatId, requestId: m.requestId, ...r });
            } catch (e: any) {
              send({ type: 'chat.rewind_result', chatId: m.chatId, requestId: m.requestId, canRewind: false, error: String(e?.message ?? e) });
            }
            break;
          }
          case 'sync':
            {
              // an API-fallback turn has no engine session but is just as alive
              const chats: Record<string, unknown>[] = chatEngine.list();
              for (const chatId of fallbackChatIds())
                if (!chats.some((c) => c.chatId === chatId)) chats.push({ chatId, sessionId: null, settings: null });
              send({ type: 'sync.state', chats });
            }
            break;
          case 'chat.interrupt':
            if (cancelFallback(m.chatId)) break; // an API-fallback turn is what is running
            await chatEngine.get(m.chatId).interrupt();
            break;
          case 'chat.fallback':
            // Billed per token: only ever on this explicit request, one run per chat.
            void runFallback(m.chatId, { text: m.text, model: m.model, effort: m.effort }, broadcast, send).catch((e) =>
              send({ type: 'chat.fallback', chatId: m.chatId, status: 'refused', error: String(e?.message ?? e) }),
            );
            break;
          case 'chat.stop_task':
            // one background subagent / shell, not the whole turn
            await chatEngine.get(m.chatId).stopTask(String(m.taskId ?? ''));
            break;
          case 'chat.permission':
            chatEngine.get(m.chatId).resolvePermission(m.requestId, !!m.allow, {
              always: !!m.always,
              suggestionIndexes: m.suggestionIndexes,
              answers: m.answers && typeof m.answers === 'object' ? m.answers : undefined,
              // a deny can carry words for Claude ("keep planning: …"), capped
              message: typeof m.message === 'string' && m.message.trim() ? m.message.trim().slice(0, 4000) : undefined,
            });
            break;
          case 'chat.set_permission_mode':
            // remember what the CLI took, not what was asked for
            setChatSettings(m.chatId, { permissionMode: await chatEngine.setPermissionMode(m.chatId, String(m.mode ?? '')) });
            break;
          case 'chat.set_model':
            // tolerate dead chats: the model also rides along on the next chat.send self-heal
            await chatEngine.setModel(m.chatId, m.model);
            setChatSettings(m.chatId, { model: String(m.model ?? '') });
            break;
          case 'chat.set_effort': {
            // no control request exists for effort — the engine respawns with `resume`
            const effort = String(m.effort ?? '');
            setChatSettings(m.chatId, { effort });
            const applied = await chatEngine.setEffort(m.chatId, effort);
            send({ type: 'chat.effort', chatId: m.chatId, effort, applied });
            break;
          }
          case 'chat.close':
            chatEngine.close(m.chatId);
            break;
          // ---- pty ----
          case 'pty.open':
            ptyManager.open(
              { ptyId: m.ptyId, mode: m.mode ?? 'claude', cwd: m.cwd, resume: m.resume, cols: m.cols, rows: m.rows },
              send,
            );
            ptysOwned.add(m.ptyId);
            break;
          case 'pty.input':
            ptyManager.input(m.ptyId, m.data);
            break;
          case 'pty.resize':
            ptyManager.resize(m.ptyId, m.cols, m.rows);
            break;
          case 'pty.close':
            ptyManager.close(m.ptyId);
            ptysOwned.delete(m.ptyId);
            break;
          // ---- file preview ----
          case 'file.watch':
          case 'file.unwatch':
            await handleFileWatch(socket, m, send);
            break;
          default:
            send({ type: 'error', error: `unknown message type ${m.type}` });
        }
      } catch (e: any) {
        send({ type: 'error', reqType: m?.type, chatId: m?.chatId, ptyId: m?.ptyId, error: String(e?.message ?? e) });
      }
    });

    socket.on('close', () => {
      sockets.delete(socket);
      // Chats keep running server-side (reconnect keeps history via resume);
      // PTYs die with their socket — a dangling interactive TUI is worse than a re-attach.
      for (const id of ptysOwned) ptyManager.close(id);
      cleanupFileWatchers(socket);
    });
  });
}
