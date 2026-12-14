/**
 * A general "ask the model" API, for anything in the console that is not a chat.
 *
 * The morning briefing, todo suggestions and anything else on the tailnet call
 * these rather than opening a chat session. Two shapes: one that answers, and
 * one that streams.
 *
 *   POST /api/ai          -> { text, json?, model, ms }
 *   POST /api/ai/stream   -> text/event-stream: delta | tool | done | error
 *
 * Backed by the installed `claude` CLI through the Agent SDK, exactly as
 * chat/engine.ts drives it, so this rides the existing subscription and needs
 * no API key. `runAi` is the only thing the rest of the server imports, so
 * swapping in a direct API client later is a change to this file alone.
 */
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { existsSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { config, EFFORT_LEVELS } from './config.js';

/**
 * Tools this endpoint may ever reach.
 *
 * Deliberately not "whatever the CLI offers". A general AI endpoint that can
 * run Bash is remote code execution on this machine for anyone holding the
 * session cookie — including anything on the tailnet that gets one. Web search
 * is the only thing `web: true` buys; Bash, Edit, Write and the MCP servers are
 * not reachable from here at all.
 */
const WEB_TOOLS = ['WebSearch', 'WebFetch'] as const;

/**
 * Every tool the CLI exposes to a non-interactive run, so the endpoint can deny
 * all of them and add back only what a request asks for.
 *
 * An allowlist alone does not work: `permissionMode: 'bypassPermissions'` auto-
 * approves everything and `allowedTools` is not consulted, which was verified
 * the hard way — asking the endpoint to list its tools returned Read, Grep,
 * Glob, CronCreate, SendMessage and WebSearch despite an empty allowlist. Read
 * and Grep alone would have let anyone with the session cookie pull the secrets
 * out of ~/.config/claude-console/env.
 *
 * `disallowedTools` is the mechanism that actually bites, and `canUseTool`
 * below is the backstop for anything added to the CLI after this was written.
 */
export const ALL_TOOLS = [
  'Bash', 'BashOutput', 'KillShell', 'Edit', 'Write', 'NotebookEdit', 'Read', 'Grep', 'Glob',
  'Task', 'Agent', 'TodoWrite', 'SlashCommand', 'Skill', 'ToolSearch', 'Workflow',
  'ListAgents', 'SendMessage', 'TaskOutput', 'TaskStop', 'Monitor', 'ReportFindings',
  'ScheduleWakeup', 'CronCreate', 'CronDelete', 'CronList', 'DesignSync',
  'EnterWorktree', 'ExitWorktree', 'PushNotification', 'RemoteTrigger',
  'WebSearch', 'WebFetch',
] as const;

/** Each call spawns a CLI process, so this is a real limit, not a formality. */
const MAX_CONCURRENT = 3;
/**
 * A ceiling, not a target. Web search plus a few fetches routinely runs past
 * four minutes; a briefing that needs more than fifteen is stuck, not slow, and
 * an unbounded wait just leaves a CLI process alive for ever.
 */
const DEFAULT_TIMEOUT_MS = 120_000;
export const LONG_TIMEOUT_MS = 900_000;
const MAX_PROMPT = 100_000;

let inFlight = 0;

export interface AiRequest {
  prompt: string;
  system?: string;
  model?: string;
  effort?: string;
  /** Allow WebSearch/WebFetch. Nothing else is ever enabled. */
  web?: boolean;
  /**
   * Names of MCP servers to attach, from `[mcp] servers` in config.ini. Names only — a request can
   * never supply a URL or a command, so it cannot point the model at a server the owner of this
   * machine did not configure. An unknown name is a 400, not a silent no-op.
   */
  mcp?: string[];
  /** Ask for JSON back and parse it defensively. */
  json?: boolean;
  timeoutMs?: number;
}

export interface AiChunk {
  type: 'delta' | 'tool' | 'done' | 'error';
  text?: string;
  name?: string;
  ms?: number;
  message?: string;
}

export class AiBusyError extends Error {
  constructor() {
    super(`Too many AI requests in flight (max ${MAX_CONCURRENT}).`);
  }
}

function badRequest(body: unknown): string | null {
  const b = body as Partial<AiRequest> | null;
  if (!b || typeof b !== 'object') return 'body must be an object';
  if (typeof b.prompt !== 'string' || !b.prompt.trim()) return 'prompt is required';
  if (b.prompt.length > MAX_PROMPT) return `prompt exceeds ${MAX_PROMPT} characters`;
  if (b.effort && !EFFORT_LEVELS.includes(b.effort as (typeof EFFORT_LEVELS)[number])) {
    return `effort must be one of ${EFFORT_LEVELS.join(', ')}`;
  }
  if (b.mcp !== undefined) {
    if (!Array.isArray(b.mcp) || b.mcp.some((name) => typeof name !== 'string')) return 'mcp must be an array of server names';
    const configured = Object.keys(config.mcpServers);
    const unknown = b.mcp.filter((name) => !configured.includes(name));
    if (unknown.length) {
      return `unknown mcp server(s): ${unknown.join(', ')}. Configured: ${configured.join(', ') || 'none'}`;
    }
  }
  return null;
}

/** The model's JSON, if it answered with any. Fenced or bare, never throws. */
export function parseJson(text: string): unknown | undefined {
  const fenced = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  const candidates = [fenced?.[1], text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1), text];
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    try {
      return JSON.parse(candidate);
    } catch {
      // try the next shape
    }
  }
  return undefined;
}

/**
 * Run one request, yielding chunks as they arrive. The non-streaming endpoint
 * is this with the deltas concatenated — one code path, so the two endpoints
 * cannot drift apart.
 */
export async function* runAi(request: AiRequest): AsyncGenerator<AiChunk> {
  if (inFlight >= MAX_CONCURRENT) throw new AiBusyError();
  inFlight += 1;
  const started = Date.now();

  const nativeCli = config.chatUseNativeCli && config.claudeBin.includes('/') && existsSync(config.claudeBin);
  const allowed = new Set<string>(request.web ? WEB_TOOLS : []);
  const requestedMcp = (request.mcp ?? []).filter((name) => name in config.mcpServers);
  // An MCP server's tools are named `mcp__<server>__<tool>`, which cannot be enumerated ahead of time,
  // so they are matched by prefix instead of listed. Only the servers this request attached count, and
  // `ALL_TOOLS` still denies every built-in the request did not ask for.
  const mcpPrefixes = requestedMcp.map((name) => `mcp__${name}__`);
  const isAllowed = (tool: string) => allowed.has(tool) || mcpPrefixes.some((prefix) => tool.startsWith(prefix));
  const options: Record<string, unknown> = {
    cwd: config.confDir,
    // Nothing here should ever ask a human: there is no one watching.
    permissionMode: 'bypassPermissions',
    allowedTools: [...allowed, ...requestedMcp.map((name) => `mcp__${name}__*`)],
    disallowedTools: ALL_TOOLS.filter((t) => !allowed.has(t)),
    // The backstop. Anything the CLI grows later is unknown to ALL_TOOLS, so
    // deny by name rather than trusting the list to stay complete.
    canUseTool: async (toolName: string, input: Record<string, unknown>) =>
      isAllowed(toolName)
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: `${toolName} is not available from /api/ai.`, interrupt: false },
  };
  if (nativeCli) options.pathToClaudeCodeExecutable = config.claudeBin;
  // `systemPrompt`, NOT `customSystemPrompt`. The Agent SDK (0.1.77) destructures `systemPrompt` out
  // of its options and maps it onto the CLI itself; `customSystemPrompt` lands in its `...rest` and is
  // dropped, leaving the run with an empty system prompt. Every system prompt this endpoint was sent
  // used to vanish silently — verified by asking for a secret word defined only in `system` and being
  // told nothing in its instructions defined one.
  if (request.system) options.systemPrompt = request.system;
  if (requestedMcp.length) {
    options.mcpServers = Object.fromEntries(requestedMcp.map((name) => [name, { type: 'http', url: config.mcpServers[name] }]));
    // Ignore this machine's own ~/.claude MCP configuration: the only servers a run may reach are the
    // ones named on the request and resolved from config.ini.
    options.strictMcpConfig = true;
  }
  const model = request.model || config.chatDefaults.model;
  if (model) options.model = model;
  const effort = request.effort || config.chatDefaults.effort;
  // These runs are one-shot and never resumed, yet each one used to leave a session file in
  // ~/.claude/projects — about 1,600 a month. The installed CLI can skip writing it; the
  // SDK's vendored CLI predates the flag, so it only goes to the native one.
  if (nativeCli) options.extraArgs = { 'no-session-persistence': null, ...(effort ? { effort } : {}) };

  const prompt = request.json
    ? `${request.prompt}\n\nRespond with JSON only. No prose, no code fence.`
    : request.prompt;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), request.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const q = query({ prompt, options: { ...options, abortController: controller } as unknown as Options });
    for await (const message of q as AsyncIterable<Record<string, any>>) {
      if (message?.type === 'assistant') {
        for (const block of message.message?.content ?? []) {
          if (block?.type === 'text' && block.text) yield { type: 'delta', text: block.text };
          if (block?.type === 'tool_use' && block.name) yield { type: 'tool', name: block.name };
        }
      }
      if (message?.type === 'result') break;
    }
    yield { type: 'done', ms: Date.now() - started };
  } catch (e: any) {
    const message = controller.signal.aborted
      ? `AI request timed out after ${(request.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000}s.`
      : String(e?.message ?? e);
    yield { type: 'error', message };
  } finally {
    clearTimeout(timeout);
    inFlight -= 1;
  }
}

/**
 * Everything at once — what the non-streaming endpoint and the briefing use.
 *
 * A run that times out has usually produced most of its answer, and throwing
 * that away costs the whole call for nothing. The partial text comes back with
 * `failure` set, so a caller that can use half an answer may, and a caller that
 * cannot still has the reason.
 */
export interface AiAnswer {
  text: string;
  json?: unknown;
  model: string;
  ms: number;
  /** set when the run did not finish cleanly; `text` is then whatever arrived */
  failure?: string;
}

export async function askAi(request: AiRequest & { allowPartial?: boolean }): Promise<AiAnswer> {
  let text = '';
  let ms = 0;
  let failure: string | undefined;
  const started = Date.now();
  for await (const chunk of runAi(request)) {
    if (chunk.type === 'delta') text += chunk.text ?? '';
    if (chunk.type === 'done') ms = chunk.ms ?? 0;
    if (chunk.type === 'error') failure = chunk.message;
  }
  const answer: AiAnswer = {
    text: text.trim(),
    json: request.json ? parseJson(text) : undefined,
    model: request.model || config.chatDefaults.model || 'default',
    ms: ms || Date.now() - started,
    failure,
  };
  // callers that cannot use a half answer keep the old behaviour
  if (failure && !request.allowPartial) throw new Error(failure);
  return answer;
}

export function registerAiRoutes(app: FastifyInstance): void {
  app.post('/api/ai', async (req, reply) => {
    const invalid = badRequest(req.body);
    if (invalid) return reply.code(400).send({ error: invalid });
    try {
      return await askAi(req.body as AiRequest);
    } catch (e: any) {
      if (e instanceof AiBusyError) return reply.code(429).send({ error: e.message });
      return reply.code(502).send({ error: String(e?.message ?? e) });
    }
  });

  app.post('/api/ai/stream', async (req, reply) => {
    const invalid = badRequest(req.body);
    if (invalid) return reply.code(400).send({ error: invalid });

    // Fastify must be told we are writing the response ourselves, or it also
    // tries to send one — and its compression hook would buffer the stream.
    reply.hijack();
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // Without this the compression plugin buffers the stream and nothing
      // arrives until the very end, which defeats the point of streaming.
      'X-Accel-Buffering': 'no',
    });

    const send = (chunk: AiChunk): void => {
      reply.raw.write(`event: ${chunk.type}\ndata: ${JSON.stringify(chunk)}\n\n`);
    };

    // A client that navigates away should not leave a CLI running.
    //
    // Watch the *response* socket, not the request. On a POST, `req.raw` emits
    // 'close' as soon as the request body has been read — which is immediately —
    // so aborting on that cancelled every stream before its first chunk.
    const controller = new AbortController();
    reply.raw.on('close', () => controller.abort());

    try {
      for await (const chunk of runAi(req.body as AiRequest)) {
        if (controller.signal.aborted) break;
        send(chunk);
      }
    } catch (e: any) {
      send({ type: 'error', message: e instanceof AiBusyError ? e.message : String(e?.message ?? e) });
    } finally {
      reply.raw.end();
    }
  });
}
