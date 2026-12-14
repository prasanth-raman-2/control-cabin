import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { randomUUID } from 'node:crypto';
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { config, EFFORT_LEVELS } from '../config.js';
import * as locks from '../lib/locks.js';
import * as store from '../db.js';
import { restoredContext } from './history.js';
import { TaskTracker, type LiveTask } from './tasks.js';

type Emit = (msg: Record<string, unknown>) => void;

interface StartParams {
  chatId: string;
  cwd: string;
  resume?: string;
  forkSession?: boolean;
  /** With `forkSession`: the branch keeps the transcript only up to this entry uuid
   *  (a branch made from an earlier turn — see chat/fork.ts). Ignored without a fork:
   *  passed on a plain resume it would cut the chat's own session short. */
  resumeSessionAt?: string;
  /** undefined = take the console default from config; '' = leave it to settings.json */
  model?: string;
  permissionMode?: string;
  /** low | medium | high | xhigh | max — a spawn-time CLI flag, see resolveEffort() */
  effort?: string;
  /** The session this chat ran on is gone from disk: the next message delivered to
   *  the CLI carries the stored conversation as a preamble. Cleared once used. */
  restoreContext?: boolean;
}

/** Chat settings after config defaults and validation — what actually reached the CLI. */
export interface ResolvedChatSettings {
  model: string;
  permissionMode: string;
  effort: string;
}

/** `--effort` only accepts these five; anything else (including '') means "don't pass it". */
function resolveEffort(value: string | undefined): string {
  const v = value === undefined ? config.chatDefaults.effort : String(value).trim().toLowerCase();
  return (EFFORT_LEVELS as readonly string[]).includes(v) ? v : '';
}

/** A model id becomes `--model <id>`, so a leading dash would turn into another flag. */
function resolveModel(value: string | undefined): string {
  const v = (value === undefined ? config.chatDefaults.model : value).trim();
  return v.startsWith('-') ? '' : v;
}

/** The modes the CLI accepts (SDK 0.3). Anything else — `delegate` from an old row or
 *  client — is dropped rather than passed on: the CLI now refuses unknown modes, and a
 *  chat would burn its revives on it. */
const PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'];

function resolvePermissionMode(value: string | undefined): string {
  const v = (value === undefined ? config.chatDefaults.permissionMode : value).trim();
  return PERMISSION_MODES.includes(v) ? v : '';
}

interface PendingPermission {
  resolve: (r: any) => void;
  toolName: string;
  input: unknown;
  suggestions: unknown[];
}

function pushable<T>() {
  const queue: T[] = [];
  let wake: ((r: IteratorResult<T>) => void) | null = null;
  let done = false;
  return {
    push(v: T) {
      if (wake) {
        wake({ value: v, done: false });
        wake = null;
      } else queue.push(v);
    },
    end() {
      done = true;
      if (wake) {
        wake({ value: undefined as never, done: true });
        wake = null;
      }
    },
    [Symbol.asyncIterator]() {
      return {
        next: (): Promise<IteratorResult<T>> => {
          if (queue.length) return Promise.resolve({ value: queue.shift()!, done: false });
          if (done) return Promise.resolve({ value: undefined as never, done: true });
          return new Promise((r) => (wake = r));
        },
      };
    },
  };
}

class ChatSession {
  readonly chatId: string;
  /** what this process was actually spawned with — the UI shows these, not the request */
  readonly settings: ResolvedChatSettings;
  sdkSessionId: string | null = null;
  private input = pushable<any>();
  private q: any = null;
  private pending = new Map<string, PendingPermission>();
  private emit: Emit;
  private closed = false;
  private stderrTail = '';
  private turnActive = false;
  /** A message was pushed to the CLI and nothing has answered it yet. Unlike
   *  `turnActive` this survives the error `result` a failed resume emits. */
  private awaitingReply = false;
  private startParams: StartParams;
  private lastEventAt = Date.now();
  private stalledNotified = false;
  /** `total_cost_usd` on a result is the RUNNING total of this process's query, not the
   *  turn's cost — summing it re-counted every earlier turn. Each result carries the
   *  increase as `cost_delta_usd`, which is what the store and the clients add up. */
  private costSeen = 0;
  /** Messages sent while a turn was running: the CLI answers them after that turn's
   *  result, so that result must not mark the session idle. */
  private queuedDuringTurn = 0;
  private idleCheck: ReturnType<typeof setTimeout> | null = null;
  /** the restored-history preamble went out in THIS process (it is cleared for good only once a session exists) */
  private preambleSent = false;
  private watchdog: ReturnType<typeof setInterval>;
  /** subagents / shells alive in this process — handed to clients in `sync.state` */
  readonly tasks = new TaskTracker();

  constructor(params: StartParams, emit: Emit) {
    this.chatId = params.chatId;
    this.startParams = params;
    this.emit = emit;
    // A bad cwd surfaces from node as a cryptic "spawn node ENOENT" — catch it here instead.
    if (!params.cwd || !existsSync(params.cwd) || !statSync(params.cwd).isDirectory()) {
      throw new Error(`working directory does not exist: ${params.cwd}`);
    }
    if (params.resume && !params.forkSession) {
      this.sdkSessionId = params.resume;
      locks.acquire(params.resume, 'chat');
    }

    const options: Options = {
      cwd: params.cwd,
      includePartialMessages: true,
      // Full parity with the interactive CLI: load user/project/local settings,
      // CLAUDE.md, skills, hooks, MCP servers, and the Claude Code system prompt.
      settingSources: ['user', 'project', 'local'],
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      canUseTool: this.canUseTool as any,
      // bypass is one of the console's modes (and its default): the SDK requires this
      // acknowledgement for it, including for a switch into it mid-session
      allowDangerouslySkipPermissions: true,
      // Back up every file before Claude edits it, so "Restore files to before this
      // message" can undo its edits (Query.rewindFiles with the message's uuid). Backups
      // outlive the process: a resumed session can still restore an earlier message.
      enableFileCheckpointing: true,
      stderr: (data: string) => {
        this.stderrTail = (this.stderrTail + data).slice(-4000);
        console.error(`[chat ${this.chatId} stderr]`, data.slice(0, 1000));
      },
    } as Options;
    // Drive the installed CLI rather than the older one pinned inside the SDK — that
    // vendored copy is what made `supportedModels()` report a stale model list while
    // `claude` in the Terminal already knew the current ones.
    const nativeCli = config.chatUseNativeCli && config.claudeBin.includes('/') && existsSync(config.claudeBin);
    if (nativeCli) (options as any).pathToClaudeCodeExecutable = config.claudeBin;
    const settings: ResolvedChatSettings = {
      model: resolveModel(params.model),
      permissionMode: resolvePermissionMode(params.permissionMode),
      effort: resolveEffort(params.effort),
    };
    if (settings.model) (options as any).model = settings.model;
    if (params.resume) (options as any).resume = params.resume;
    if (params.forkSession) (options as any).forkSession = true;
    if (params.forkSession && params.resume && params.resumeSessionAt) (options as any).resumeSessionAt = params.resumeSessionAt;
    if (settings.permissionMode) (options as any).permissionMode = settings.permissionMode;
    // Reasoning effort has no SDK option or control request in 0.1.x — it is a CLI
    // flag (`--effort high`), passed through `extraArgs`. Only the *installed* CLI
    // knows the flag; the copy vendored inside the SDK would reject it as unknown,
    // so effort silently sits out when `[chat] use_native_cli = false`.
    if (settings.effort && nativeCli) (options as any).extraArgs = { effort: settings.effort };
    else if (settings.effort) settings.effort = '';
    this.settings = settings;

    store.chatStarted(
      params.chatId,
      params.cwd,
      params.resume ? `session ${params.resume.slice(0, 8)}` : path.basename(params.cwd),
      settings,
    );

    // Stall watchdog: a turn with no events for 3 minutes usually means an API-side
    // block (session limit, rate limit) — tell the UI instead of spinning forever.
    // A turn waiting on the user (a question or permission card) is not stalled.
    this.watchdog = setInterval(() => {
      if (this.turnActive && !this.pending.size && !this.stalledNotified && Date.now() - this.lastEventAt > 180_000) {
        this.stalledNotified = true;
        this.emit({
          type: 'chat.stalled',
          chatId: this.chatId,
          error:
            'No output for 3 minutes. This usually means a usage/session limit or network stall — you can wait, Stop, or check `claude` in the Terminal tab.',
        });
      }
    }, 30_000);

    this.q = query({ prompt: this.input as AsyncIterable<any>, options });
    void this.pump();
    // Introspect immediately (control channel works before the first turn) so the
    // slash-command palette and model list are available in a freshly opened chat.
    void this.introspectWithRetry();
  }

  /** True while a turn is in flight — nothing may respawn the process under it. */
  get busy(): boolean {
    return this.turnActive;
  }

  private metaSent = false;

  private async introspectWithRetry(): Promise<void> {
    for (let i = 0; i < 5 && !this.metaSent && !this.closed; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? 1500 : 3000));
      await this.introspect();
    }
  }

  /** Adapter kept signature-agnostic across SDK versions. */
  private canUseTool = async (...args: any[]): Promise<any> => {
    let toolName: string;
    let input: unknown;
    let extra: any;
    if (typeof args[0] === 'string') {
      [toolName, input, extra] = args;
    } else {
      toolName = args[0]?.tool_name ?? args[0]?.toolName ?? 'unknown';
      input = args[0]?.input ?? {};
      extra = args[1];
    }
    const suggestions: unknown[] = extra?.suggestions ?? args[0]?.suggestions ?? [];
    const requestId = randomUUID();
    const decision = await new Promise<any>((resolve) => {
      this.pending.set(requestId, { resolve, toolName, input, suggestions });
      this.emit({ type: 'chat.permission_request', chatId: this.chatId, requestId, toolName, input, suggestions });
      extra?.signal?.addEventListener?.('abort', () => {
        if (this.pending.delete(requestId)) {
          this.emit({ type: 'chat.permission_cancelled', chatId: this.chatId, requestId });
          resolve({ behavior: 'deny', message: 'cancelled', interrupt: false });
        }
      });
    });
    return decision;
  };

  resolvePermission(
    requestId: string,
    allow: boolean,
    opts: { always?: boolean; suggestionIndexes?: number[]; answers?: Record<string, string>; message?: string } = {},
  ): void {
    const p = this.pending.get(requestId);
    if (!p) return;
    this.pending.delete(requestId);
    // Persisted, so a replay knows the card was answered: otherwise only the turn's
    // `result` clears it, and a reload before that (a long subagent run) asks again.
    this.lastEventAt = Date.now();
    this.emit({ type: 'chat.permission_resolved', chatId: this.chatId, requestId });
    if (!allow) {
      p.resolve({ behavior: 'deny', message: opts.message ?? 'Denied by user in web console', interrupt: false });
      return;
    }
    // AskUserQuestion is answered through this same channel: the CLI raises it as
    // a permission request even under bypassPermissions, and the chosen options
    // ride back as `answers` on the tool input. Without them the tool runs anyway
    // and reports "The user did not answer the questions."
    const input: any =
      opts.answers && Object.keys(opts.answers).length
        ? { ...(p.input as Record<string, unknown>), answers: opts.answers }
        : p.input;
    const result: any = { behavior: 'allow', updatedInput: input };
    if (opts.always && p.suggestions.length) {
      const idx = opts.suggestionIndexes?.length ? opts.suggestionIndexes : [0];
      result.updatedPermissions = idx.map((i) => p.suggestions[i]).filter(Boolean);
    }
    p.resolve(result);
  }

  private async pump(): Promise<void> {
    try {
      for await (const message of this.q) {
        if (this.closed) break;
        const m = message as any;
        this.lastEventAt = Date.now();
        this.stalledNotified = false;
        this.tasks.observe(m);
        if (m?.type === 'result') {
          // a message queued behind this turn is answered next — still busy
          if (this.queuedDuringTurn > 0) {
            this.queuedDuringTurn = 0;
            const at = this.lastEventAt;
            if (this.idleCheck) clearTimeout(this.idleCheck);
            // …unless nothing follows (the queue was dropped): then it really is idle
            this.idleCheck = setTimeout(() => {
              if (this.lastEventAt === at) this.turnActive = false;
            }, 15_000);
          } else this.turnActive = false;
          const total = typeof m.total_cost_usd === 'number' ? m.total_cost_usd : 0;
          m.cost_delta_usd = Math.max(0, total - this.costSeen);
          this.costSeen = Math.max(this.costSeen, total);
          void this.reportContext();
        }
        if ((m?.type === 'assistant' && !m.parent_tool_use_id) || (m?.type === 'result' && !m.is_error)) this.awaitingReply = false;
        if (m?.type === 'system' && m?.subtype === 'init' && m?.session_id) {
          const newId = m.session_id as string;
          if (this.sdkSessionId && this.sdkSessionId !== newId) locks.release(this.sdkSessionId);
          this.sdkSessionId = newId;
          locks.acquire(newId, 'chat');
          // a session exists now: later respawns resume it and need no preamble
          this.startParams.restoreContext = false;
          this.emit({ type: 'chat.started', chatId: this.chatId, sessionId: newId, init: m });
          void this.introspect();
          continue;
        }
        this.emit({ type: 'chat.event', chatId: this.chatId, event: m });
      }
      if (!this.closed) this.emit({ type: 'chat.closed', chatId: this.chatId });
    } catch (e: any) {
      if (this.closed) return;
      const detail = this.stderrTail ? ` — stderr: …${this.stderrTail.slice(-600)}` : '';
      console.error(`[chat ${this.chatId}] error:`, e?.message ?? e, this.stderrTail.slice(-1500));
      this.emit({ type: 'chat.error', chatId: this.chatId, error: String(e?.message ?? e) + detail });
    } finally {
      this.dispose();
    }
  }

  /** How full the context window is, after each turn — the meter above the composer. */
  private async reportContext(): Promise<void> {
    try {
      const u = await this.q?.getContextUsage?.({ detail: 'summary' });
      if (!u || this.closed) return;
      this.emit({
        type: 'chat.context',
        chatId: this.chatId,
        totalTokens: u.totalTokens ?? null,
        maxTokens: u.maxTokens ?? null,
        percentage: u.percentage ?? null,
        autoCompactThreshold: u.autoCompactThreshold ?? null,
      });
    } catch {
      /* best-effort: older CLIs do not answer this control request */
    }
  }

  /** MCP servers as this session sees them (they connect in the background, so a tool can be missing). */
  async mcpStatus(): Promise<{ name: string; status: string; error?: string; tools?: number }[]> {
    const list = (await this.q?.mcpServerStatus?.()) ?? [];
    return list.map((s: any) => ({
      name: String(s.name),
      status: String(s.status),
      ...(s.error ? { error: String(s.error).slice(0, 300) } : {}),
      ...(Array.isArray(s.tools) ? { tools: s.tools.length } : {}),
    }));
  }

  async reconnectMcp(name: string): Promise<void> {
    await this.q?.reconnectMcpServer?.(name);
  }

  /** Stop one background task (a subagent or a background shell) without ending the turn. */
  async stopTask(taskId: string): Promise<void> {
    await this.q?.stopTask?.(taskId);
  }

  private async introspect(): Promise<void> {
    if (this.metaSent || this.closed) return;
    try {
      const [commands, models] = await Promise.all([
        this.q?.supportedCommands?.() ?? [],
        this.q?.supportedModels?.() ?? [],
      ]);
      if (this.closed) return;
      if ((commands?.length ?? 0) === 0 && (models?.length ?? 0) === 0) return; // not ready yet
      this.metaSent = true;
      this.emit({
        type: 'chat.meta',
        chatId: this.chatId,
        commands: commands ?? [],
        models: models ?? [],
        // SDK 0.3: `delegate` is gone, `auto` (a safety classifier decides) is new, and an
        // unknown mode is now rejected instead of ignored
        permissionModes: ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'],
        effortLevels: EFFORT_LEVELS,
        settings: this.settings,
      });
    } catch {
      /* introspection is best-effort */
    }
  }

  /** Returns the message's uuid — the id its file checkpoint is kept under. */
  send(text: string): string {
    if (this.turnActive) this.queuedDuringTurn += 1;
    this.turnActive = true;
    this.lastEventAt = Date.now();
    const uuid = randomUUID();
    // titling is the DB's job (auto_title lock) — sessions restart constantly and any
    // in-memory "already named" flag would be reset by the next respawn
    store.recordUserMessage(this.chatId, text, uuid);
    this.deliver(text, uuid);
    return uuid;
  }

  /** Put the files Claude changed since message `uuid` back as they were before it (dryRun: only say what would change). */
  async rewindFiles(uuid: string, dryRun: boolean): Promise<Record<string, unknown>> {
    if (!this.q?.rewindFiles) throw new Error('this Claude Code version cannot restore files');
    return (await this.q.rewindFiles(uuid, { dryRun })) as Record<string, unknown>;
  }

  /** True while a delivered message has had no answer — what a stale-resume restart must not lose. */
  get unanswered(): boolean {
    return this.awaitingReply;
  }

  /**
   * Hand the stored, still-unanswered message to this (fresh) session. It was
   * pushed to a process that died on a stale resume id, so nothing ever read it.
   * Not recorded again — it is already in the event store.
   */
  redeliver(): boolean {
    if (this.closed || !this.startParams.restoreContext) return false;
    const { pending } = restoredContext(this.chatId);
    if (!pending) return false;
    this.turnActive = true;
    this.lastEventAt = Date.now();
    this.deliver(pending);
    return true;
  }

  private deliver(text: string, uuid: string = randomUUID()): void {
    this.awaitingReply = true;
    if (this.startParams.restoreContext && !this.preambleSent) {
      // Once per process. The flag itself is cleared on the first `chat.started`: a
      // process that dies before that must still hand its successor the history.
      this.preambleSent = true;
      try {
        const { preamble, pending } = restoredContext(this.chatId);
        text = preamble + (pending || text);
      } catch (e) {
        console.error(`[chat ${this.chatId}] could not rebuild context:`, e);
      }
    }
    this.input.push({
      type: 'user',
      // our own id for the message: the CLI keys its file checkpoint by it
      uuid,
      message: { role: 'user', content: [{ type: 'text', text }] },
      parent_tool_use_id: null,
      session_id: this.sdkSessionId ?? '',
    });
  }

  async interrupt(): Promise<void> {
    try {
      await this.q?.interrupt?.();
    } catch (e: any) {
      this.emit({ type: 'chat.error', chatId: this.chatId, error: `interrupt failed: ${e?.message ?? e}` });
    }
  }

  /** Returns the mode the CLI actually took (SDK 0.3 answers with it). */
  async setPermissionMode(mode: string): Promise<string> {
    const r = await this.q?.setPermissionMode?.(mode);
    this.settings.permissionMode = typeof r?.mode === 'string' ? r.mode : mode;
    return this.settings.permissionMode;
  }

  /**
   * Change effort in place (SDK 0.3 `applyFlagSettings`): no respawn, so background
   * agents and shells keep running. False when this CLI cannot — the caller respawns.
   */
  async applyEffort(effort: string): Promise<boolean> {
    if (!this.q?.applyFlagSettings) return false;
    try {
      await this.q.applyFlagSettings({ effortLevel: resolveEffort(effort) || null });
      this.settings.effort = resolveEffort(effort);
      return true;
    } catch (e) {
      console.error(`[chat ${this.chatId}] applyFlagSettings(effort) failed, respawning instead:`, e);
      return false;
    }
  }

  async setModel(model?: string): Promise<void> {
    await this.q?.setModel?.(model);
    this.settings.model = model ?? '';
  }

  close(): void {
    if (this.closed) return;
    // Mark the old process closed before it can finish asynchronously and
    // remove a replacement session that now owns the same chat id.
    this.dispose();
    this.input.end();
    try {
      this.q?.close?.();
    } catch {}
    this.emit({ type: 'chat.closed', chatId: this.chatId });
  }

  private dispose(): void {
    if (this.closed) return;
    this.closed = true;
    this.tasks.clear(); // they die with the process
    clearInterval(this.watchdog);
    if (this.idleCheck) clearTimeout(this.idleCheck);
    if (this.sdkSessionId) locks.release(this.sdkSessionId);
    for (const [id, p] of this.pending) {
      p.resolve({ behavior: 'deny', message: 'session closed', interrupt: false });
      this.pending.delete(id);
    }
  }
}

const RECOVERABLE = /exited with code|only prompt commands|process ended|No conversation found|No message found with message\.uuid/i;
/** The session (or, for a branch, its fork point) cannot be resumed: compaction or the
 *  CLI's transcript cleanup took it. Only a fresh session with stored history can go on. */
const STALE_RESUME = /No conversation found|No message found with message\.uuid/i;

export class ChatEngine {
  private sessions = new Map<string, ChatSession>();
  /** Last start params + emitter per chat, so a settings change can respawn the
   *  session exactly as it was, only with the new value. */
  private params = new Map<string, StartParams>();
  private emitters = new Map<string, Emit>();
  private revives = new Map<string, { count: number; since: number }>();
  /** Chats we closed on purpose (close button, delete). Their process death arrives
   *  asynchronously and looks exactly like a crash — without this it would auto-revive. */
  private closing = new Set<string>();

  start(params: StartParams, emit: Emit): void {
    if (this.sessions.has(params.chatId)) throw new Error(`chat ${params.chatId} already running`);
    this.closing.delete(params.chatId); // a chat.send self-heal reuses the id — it is alive again
    this.params.set(params.chatId, params);
    this.emitters.set(params.chatId, emit);
    const s = new ChatSession(params, (msg) => {
      // The chat must FEEL always-on: recoverable process deaths (bad slash command,
      // harness exit, stale resume id) respawn automatically — soft notice, never a crash.
      if (msg.type === 'chat.error' && !this.closing.has(params.chatId) && RECOVERABLE.test(String((msg as any).error ?? ''))) {
        const errText = String((msg as any).error ?? '');
        const dead = this.sessions.get(params.chatId);
        // a stale/unknown session id means resume is impossible — restart fresh instead
        const staleResume = STALE_RESUME.test(errText);
        const lostForkPoint = /No message found with message\.uuid/i.test(errText);
        const sessionId = staleResume ? undefined : dead?.sdkSessionId ?? params.resume;
        // the message that hit the dead resume id was never read by anything — the fresh session answers it
        const redeliver = staleResume && !!dead?.unanswered;
        let r = this.revives.get(params.chatId);
        if (!r || Date.now() - r.since > 600_000) r = { count: 0, since: Date.now() };
        if (r.count < 3) {
          r.count += 1;
          this.revives.set(params.chatId, r);
          this.sessions.delete(params.chatId);
          const notice = {
            type: 'chat.stalled',
            chatId: params.chatId,
            error: lostForkPoint
              ? 'The point this branch starts from is no longer in the original session (it was compacted) — continuing in a fresh session, with the history above as context.'
              : staleResume
              ? 'The original session is no longer on disk — continuing in a fresh one, with this chat’s stored history as context.'
              : 'The session process ended — restarted it automatically, just keep chatting.',
          };
          const seq = store.recordEvent(params.chatId, notice);
          if (seq) (notice as any)._seq = seq;
          emit(notice);
          setTimeout(() => {
            try {
              if (!this.sessions.has(params.chatId) && !this.closing.has(params.chatId) && this.params.has(params.chatId)) {
                const prev = this.params.get(params.chatId)!;
                // A branch that died before its first answer has no session yet: it must
                // fork its source again — resuming the source plainly would write into it.
                const forkPending = !!prev.forkSession && !dead?.sdkSessionId && !staleResume;
                this.start(
                  forkPending
                    ? prev
                    : {
                        ...prev,
                        resume: sessionId,
                        forkSession: false,
                        resumeSessionAt: undefined,
                        restoreContext: staleResume || prev.restoreContext,
                      },
                  emit,
                );
                if (redeliver && this.sessions.get(params.chatId)?.redeliver()) {
                  const resent = { type: 'chat.resent', chatId: params.chatId };
                  const rseq = store.recordEvent(params.chatId, resent);
                  if (rseq) (resent as any)._seq = rseq;
                  emit(resent);
                }
              }
            } catch (e) {
              console.error(`[chat ${params.chatId}] auto-revive failed:`, e);
            }
          }, 400);
          return;
        }
      }
      // persist first (dump + DB), attach the row id as a replay cursor, then broadcast
      const seq = store.recordEvent(params.chatId, msg);
      if (seq) (msg as any)._seq = seq;
      emit(msg);
      if (msg.type === 'chat.closed' || msg.type === 'chat.error') {
        this.sessions.delete(params.chatId);
        this.closing.delete(params.chatId);
      }
    });
    this.sessions.set(params.chatId, s);
  }

  get(chatId: string): ChatSession {
    const s = this.sessions.get(chatId);
    if (!s) throw new Error(`no running chat ${chatId}`);
    return s;
  }

  /** Chats with a turn in flight — maintenance waits for zero. */
  busyCount(): number {
    return [...this.sessions.values()].filter((s) => s.busy).length;
  }

  /** Active chats with their session ids — used for client resync after reconnects. */
  list(): { chatId: string; sessionId: string | null; settings: ResolvedChatSettings; tasks: LiveTask[] }[] {
    return [...this.sessions.values()].map((s) => ({
      chatId: s.chatId,
      sessionId: s.sdkSessionId,
      settings: s.settings,
      tasks: s.tasks.list(),
    }));
  }

  /**
   * Change effort on an existing chat. SDK 0.1.x has no control request for it (the
   * level is a spawn-time CLI flag), so the session is respawned with `resume` — the
   * transcript continues, only the process is new. A running turn is never cut off:
   * mid-turn the new level is remembered and takes effect on the next spawn.
   */
  async setEffort(chatId: string, effort: string): Promise<'applied' | 'restarted' | 'pending'> {
    const prev = this.params.get(chatId);
    const live = this.sessions.get(chatId);
    const emit = this.emitters.get(chatId);
    // a branch with no session of its own yet keeps forking its source (see auto-revive)
    const forkPending = !!prev?.forkSession && !live?.sdkSessionId;
    const next: StartParams = forkPending
      ? { ...prev!, effort }
      : {
          ...(prev ?? { chatId, cwd: '' }),
          effort,
          forkSession: false,
          resumeSessionAt: undefined,
          resume: live?.sdkSessionId ?? prev?.resume,
        };
    this.params.set(chatId, next);
    // in place when the CLI can (even mid-turn — it is a setting, not a respawn)
    if (live && (await live.applyEffort(effort))) return 'applied';
    if (!live || !emit || live.busy || !next.cwd) return 'pending';
    this.close(chatId);
    this.start(next, emit);
    return 'restarted';
  }

  /** The params a later `chat.send` self-heal should reuse (cwd, model, effort, …). */
  lastParams(chatId: string): StartParams | undefined {
    return this.params.get(chatId);
  }

  async setModel(chatId: string, model?: string): Promise<void> {
    await this.sessions.get(chatId)?.setModel(model);
    const prev = this.params.get(chatId);
    if (prev) this.params.set(chatId, { ...prev, model: model ?? '' });
  }

  /** Returns the effective mode — what later respawns and the DB should remember. */
  async setPermissionMode(chatId: string, permissionMode: string): Promise<string> {
    const taken = (await this.sessions.get(chatId)?.setPermissionMode(permissionMode)) ?? permissionMode;
    const prev = this.params.get(chatId);
    if (prev) this.params.set(chatId, { ...prev, permissionMode: taken });
    return taken;
  }

  maybe(chatId: string): ChatSession | undefined {
    return this.sessions.get(chatId);
  }

  close(chatId: string): void {
    this.closing.add(chatId);
    this.sessions.get(chatId)?.close();
    this.sessions.delete(chatId);
  }

  /** Deleting a chat drops its remembered start params too — nothing may respawn it. */
  forget(chatId: string): void {
    this.close(chatId);
    this.params.delete(chatId);
    this.emitters.delete(chatId);
    this.revives.delete(chatId);
  }

  closeAll(): void {
    for (const [id, s] of this.sessions) {
      this.closing.add(id);
      s.close();
    }
    this.sessions.clear();
  }
}

export const chatEngine = new ChatEngine();
