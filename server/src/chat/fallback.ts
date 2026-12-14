import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { config, EFFORT_LEVELS } from '../config.js';
import * as store from '../db.js';
import { chatEngine } from './engine.js';
import { storedTurns, trimTurns } from './history.js';

/**
 * API fallback: answer a chat turn through the user's own Anthropic API key when
 * the Claude Code session cannot (usage limit, stall).
 *
 * Billed per token, so it only ever runs on an explicit `chat.fallback` from the
 * client — never automatically — and one run per chat at a time. The turn is a
 * plain-text conversation rebuilt from this chat's stored events: no tools, no
 * files. The Python worker (server/fallback/chat.py, litellm) streams JSON lines;
 * they are re-emitted as SDK-shaped `chat.event`s, so every client renders the
 * answer exactly like a Claude Code reply and replay needs nothing new.
 */

type Emit = (msg: Record<string, unknown>) => void;

const KEY_NAME = 'CONSOLE_FALLBACK_API_KEY';
// The env file is loaded into process.env, and every Claude Code chat inherits
// process.env — with bypassPermissions, a shell command away from printing it.
// The worker gets the key on its own; nothing else needs to see it.
delete process.env[KEY_NAME];

const SCRIPT = path.resolve(import.meta.dirname, '../../fallback/chat.py');

const SYSTEM = [
  'You are Claude, continuing a conversation from Control Cabin, a web interface for Claude Code.',
  "The user's Claude Code session could not answer (a usage limit or a stall), so this turn goes through the Anthropic API instead.",
  'In this mode you have no tools: you cannot read files, run commands, browse the web, or see tool output.',
  'Earlier turns may mention tool calls whose results are not included here.',
  'Answer from the conversation itself, and say plainly when a request needs tools or files you cannot reach.',
  'Format answers with Markdown.',
].join(' ');

/** Models the console's model menu may hold, as the API names them. */
const ALIASES: Record<string, string> = {
  default: 'claude-opus-5-5',
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  fable: 'claude-fable-5-2',
};

/** One per chat with a fallback in flight — claimed BEFORE any await, so two
 *  clicks (two tabs, phone + laptop) can never both reach the paid call. */
interface Run {
  child: ChildProcess | null;
  cancelled: boolean;
  timedOut: boolean;
}
const runs = new Map<string, Run>();
const RUN_LIMIT_MS = 20 * 60_000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Read per call, not at startup: the Settings page rewrites the env file without a restart. */
function apiKey(): string {
  try {
    for (const line of readFileSync(config.envFile, 'utf8').split('\n')) {
      if (line.startsWith(`${KEY_NAME}=`)) return line.slice(KEY_NAME.length + 1).trim();
    }
  } catch {
    /* no env file → no key */
  }
  return '';
}

/** What /api/status tells the client: whether to offer the fallback at all. */
export function fallbackInfo(): { enabled: boolean; model: string } {
  const enabled = config.fallback.enabled && existsSync(config.fallback.python) && existsSync(SCRIPT) && apiKey() !== '';
  return { enabled, model: config.fallback.model };
}

/** Chats with a fallback in flight — `sync.state` counts them as alive. */
export function fallbackChatIds(): string[] {
  return [...runs.keys()];
}

/** Stop an in-flight fallback turn, even one still waiting to start. True when there was one. */
export function cancelFallback(chatId: string): boolean {
  const run = runs.get(chatId);
  if (!run) return false;
  run.cancelled = true;
  run.child?.kill('SIGTERM');
  return true;
}

export function resolveFallbackModel(chatModel: unknown): string {
  const raw = String(config.fallback.model || chatModel || config.chatDefaults.model || 'claude-opus-5-5')
    .replace(/\[[^\]]*\]$/, '') // "claude-opus-5-5[1m]" → the API id
    .trim()
    .toLowerCase();
  const model = ALIASES[raw] ?? raw;
  return /^claude-[a-z0-9-]+$/.test(model) ? model : 'claude-opus-5-5';
}

/**
 * One fallback turn. `text`, when given, is a new user message (the composer in
 * API mode); without it the turn answers the chat's last unanswered message
 * ("Continue with API" after a limit). `persist` records + broadcasts, `reply`
 * answers only the asking socket (refusals are not chat history).
 */
export async function runFallback(
  chatId: string,
  opts: { text?: string; model?: unknown; effort?: unknown },
  broadcast: Emit,
  reply: Emit,
): Promise<void> {
  // `busy` keeps the client in API mode; every other reason drops it back to Claude Code
  const refuse = (reason: 'busy' | 'answered' | 'setup' | 'gone', error: string) =>
    reply({ type: 'chat.fallback', chatId, status: 'refused', reason, error });
  const persist: Emit = (msg) => {
    const seq = store.recordEvent(chatId, msg);
    if (seq) msg._seq = seq;
    broadcast(msg);
  };

  if (!store.chatExists(chatId)) return refuse('gone', 'This chat no longer exists.');
  if (runs.has(chatId)) return refuse('busy', 'An API answer is already being written for this chat.');
  const key = apiKey();
  if (!config.fallback.enabled || !key) return refuse('setup', `The API fallback is off: set ${KEY_NAME} in ${config.envFile}.`);
  if (!existsSync(config.fallback.python))
    return refuse('setup', `The API fallback is not installed: run server/fallback/install.sh (missing ${config.fallback.python}).`);

  const run: Run = { child: null, cancelled: false, timedOut: false };
  runs.set(chatId, run); // no await since the runs.has() check above
  let killer: ReturnType<typeof setTimeout> | undefined;
  const model = resolveFallbackModel(opts.model);
  try {
    const text = typeof opts.text === 'string' ? opts.text.trim() : '';
    if (text) store.recordUserMessage(chatId, text); // first, so a Stop below never loses it

    // Claude Code may still be mid-turn (a stall): stop it, or both would answer.
    // Bounded, so a wedged CLI cannot hang the click; and its own `result` should
    // land before "started", or a client could read it as the end of this run.
    const live = chatEngine.maybe(chatId);
    if (live?.busy) {
      await Promise.race([live.interrupt().catch(() => {}), sleep(5000)]);
      for (let i = 0; i < 50 && live.busy; i++) await sleep(100);
    }
    if (run.cancelled) {
      broadcast({ type: 'chat.fallback', chatId, status: 'stopped', model, error: 'Stopped before the API was called.' });
      return;
    }

    const all = storedTurns(chatId);
    if (!all.length) return refuse('answered', 'There is nothing to answer yet — type a message.');
    if (all[all.length - 1].role !== 'user') return refuse('answered', 'The last message already has an answer — type a new one.');
    const { kept, dropped } = trimTurns(all, config.fallback.historyChars);
    const effort = (EFFORT_LEVELS as readonly string[]).includes(String(opts.effort)) ? String(opts.effort) : '';
    persist({ type: 'chat.fallback', chatId, status: 'started', model, turns: kept.length, dropped });

    const child = spawn(config.fallback.python, ['-I', SCRIPT], {
      // a minimal environment: the key and nothing else of this server's secrets
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: homedir(),
        LANG: 'C.UTF-8',
        ANTHROPIC_API_KEY: key,
        // litellm otherwise downloads its price map and Anthropic beta-header
        // config from GitHub on every import
        LITELLM_LOCAL_MODEL_COST_MAP: 'True',
        LITELLM_LOCAL_ANTHROPIC_BETA_HEADERS: 'True',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    run.child = child;
    if (run.cancelled) child.kill('SIGTERM'); // a Stop that landed between the check and the spawn
    killer = setTimeout(() => {
      run.timedOut = true;
      child.kill('SIGTERM');
    }, RUN_LIMIT_MS);

    let streamed = '';
    let done: any = null;
    let failure: string | null = null;
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-2000);
    });
    const exited = new Promise<number | null>((resolve) => {
      child.on('error', (e: NodeJS.ErrnoException) => {
        failure = e.code === 'ENOENT' ? `The fallback Python is missing (${config.fallback.python}).` : String(e.message);
        resolve(null);
      });
      child.on('close', (code) => resolve(code));
    });
    child.stdin?.on('error', () => {}); // EPIPE when the spawn itself failed; 'error' above says why
    child.stdin?.end(JSON.stringify({ model, system: SYSTEM, messages: kept, max_tokens: config.fallback.maxTokens, effort }));

    if (child.stdout) {
      for await (const line of createInterface({ input: child.stdout })) {
        let out: any;
        try {
          out = JSON.parse(line);
        } catch {
          continue; // a stray print from a dependency is not protocol
        }
        if (out.t === 'delta' && typeof out.text === 'string') {
          streamed += out.text;
          persist({
            type: 'chat.event',
            chatId,
            event: {
              type: 'stream_event',
              event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: out.text } },
              parent_tool_use_id: null,
            },
          });
        } else if (out.t === 'done') {
          done = out;
        } else if (out.t === 'error') {
          failure = String(out.error ?? 'The API call failed.');
        }
      }
    }
    const code = await exited;

    // Whatever arrived is kept, even from a run that failed or was stopped halfway.
    const answer = done ? String(done.text ?? '') : streamed;
    if (answer) {
      persist({
        type: 'chat.event',
        chatId,
        event: {
          type: 'assistant',
          message: { id: `fallback-${randomUUID()}`, type: 'message', role: 'assistant', model, content: [{ type: 'text', text: answer }] },
          parent_tool_use_id: null,
          session_id: '',
        },
      });
    }
    if (done) {
      // no `result` text: the answer is already stored once, and a second copy would
      // push the row past the 32 KB cap that truncates every string in it
      persist({
        type: 'chat.event',
        chatId,
        event: {
          type: 'result',
          subtype: 'success',
          is_error: false,
          total_cost_usd: typeof done.cost_usd === 'number' ? done.cost_usd : 0,
          usage: done.usage,
          fallback: { model, finish: done.finish ?? null, costKnown: typeof done.cost_usd === 'number', dropped },
        },
      });
      return;
    }
    const stopped = !failure && child.signalCode === 'SIGTERM';
    const error = run.timedOut
      ? `The answer took longer than ${RUN_LIMIT_MS / 60_000} minutes and was cut off.`
      : stopped
        ? 'Stopped.'
        : failure ?? `The fallback worker exited with code ${code}${stderr ? `: ${stderr.trim().split('\n').pop()}` : ''}`;
    persist({ type: 'chat.fallback', chatId, status: stopped || run.timedOut ? 'stopped' : 'failed', model, error });
  } catch (e: any) {
    // a DB write or a spawn that threw: still end the run where every client can see it
    persist({ type: 'chat.fallback', chatId, status: 'failed', model, error: String(e?.message ?? e) });
  } finally {
    clearTimeout(killer);
    runs.delete(chatId);
  }
}
