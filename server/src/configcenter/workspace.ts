import type { FastifyInstance } from 'fastify';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { config } from '../config.js';
import { safePath } from '../fileview.js';
import { rawDb } from '../db.js';
import { assertEditable, readTextIfExists } from '../lib/files.js';
import { mcpAdd, mcpList, mcpRemove } from './mcp.js';

/**
 * "Claude setup" for one folder (a workspace or a chat's folder): the skills, agents and
 * slash commands Claude Code loads there — the folder's own `.claude/`, each parent's up to
 * home, and the user's — its MCP servers by scope with their health, and what the latest
 * session in that folder actually loaded. Edits go through the existing config-file
 * routes (PUT/DELETE /api/config/file), which only ever touch Claude's own files.
 */

type Kind = 'skills' | 'agents' | 'commands';

interface Item {
  name: string;
  path: string;
  description: string | null;
  /** where it comes from: 'user', or the folder whose .claude holds it */
  scope: 'user' | 'project';
  folder: string;
}

/** The folder and its parents up to (not including) home — where project-scope files can live. */
function folderChain(dir: string): string[] {
  const out: string[] = [];
  for (let d = dir; d && d !== '/' && d !== config.home && out.length < 8; d = path.dirname(d)) out.push(d);
  return out;
}

async function describe(file: string): Promise<string | null> {
  const raw = await readTextIfExists(file).catch(() => null);
  if (!raw) return null;
  try {
    const d = matter(raw).data as { description?: unknown };
    return typeof d.description === 'string' ? d.description.slice(0, 300) : null;
  } catch {
    return null;
  }
}

/** `<base>/<name>/SKILL.md` (skills) or `<base>/**\/*.md` (agents, commands — commands nest as /a:b). */
async function listKind(base: string, kind: Kind, scope: Item['scope'], folder: string): Promise<Item[]> {
  const out: Item[] = [];
  if (kind === 'skills') {
    const dirs = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
    for (const d of dirs) {
      if (!d.isDirectory() && !d.isSymbolicLink()) continue;
      const file = path.join(base, d.name, 'SKILL.md');
      if (!(await fs.stat(file).catch(() => null))?.isFile()) continue;
      out.push({ name: d.name, path: file, description: await describe(file), scope, folder });
    }
  } else {
    const files = ((await fs.readdir(base, { recursive: true }).catch(() => [])) as string[]).filter((f) => f.endsWith('.md'));
    for (const f of files.slice(0, 300)) {
      const file = path.join(base, f);
      const name = f.replace(/\.md$/, '').split(path.sep).join(':');
      out.push({ name, path: file, description: await describe(file), scope, folder });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** ~/.claude.json, read-only (the CLI owns it; changes go through `claude mcp`). */
async function claudeJson(): Promise<any> {
  try {
    return JSON.parse(await fs.readFile(config.claudeJson, 'utf8'));
  } catch {
    return {};
  }
}

function serverSummary(spec: any): string {
  if (!spec || typeof spec !== 'object') return '';
  if (spec.url) return `${spec.type ?? 'http'} ${spec.url}`;
  return [spec.command, ...(Array.isArray(spec.args) ? spec.args : [])].filter(Boolean).join(' ').slice(0, 200);
}

export function registerWorkspaceSetupRoutes(app: FastifyInstance): void {
  app.get('/api/setup/items', async (req, reply) => {
    const q = req.query as { dir?: string; kind?: string };
    const kind = q.kind === 'agents' || q.kind === 'commands' ? q.kind : q.kind === 'skills' ? 'skills' : null;
    if (!kind) return reply.code(400).send({ error: 'kind must be skills, agents or commands' });
    let dir: string;
    try {
      dir = await safePath(String(q.dir ?? ''));
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message) });
    }
    const project: Item[] = [];
    for (const d of folderChain(dir)) project.push(...(await listKind(path.join(d, '.claude', kind), kind, 'project', d)));
    const user = await listKind(path.join(config.claudeDir, kind), kind, 'user', config.claudeDir);
    // where a new one would go for this folder
    return { project, user, projectBase: path.join(dir, '.claude', kind), userBase: path.join(config.claudeDir, kind) };
  });

  app.get('/api/setup/read', async (req, reply) => {
    try {
      const p = assertEditable(String((req.query as { path?: string }).path ?? ''));
      const content = await readTextIfExists(p);
      if (content === null) return reply.code(404).send({ error: 'not found' });
      return { path: p, content };
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message) });
    }
  });

  // MCP servers for a folder: what is configured per scope (read from the CLI's own files)
  // plus health from `claude mcp list` run IN that folder — it connects to each server, so
  // the client asks for it separately (`health=1`) and shows the list first.
  app.get('/api/setup/mcp', async (req, reply) => {
    const q = req.query as { dir?: string; health?: string };
    let dir: string;
    try {
      dir = await safePath(String(q.dir ?? ''));
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message) });
    }
    const cj = await claudeJson();
    const rows: { name: string; scope: 'user' | 'local' | 'project'; summary: string }[] = [];
    for (const [name, spec] of Object.entries(cj.mcpServers ?? {})) rows.push({ name, scope: 'user', summary: serverSummary(spec) });
    for (const [name, spec] of Object.entries(cj.projects?.[dir]?.mcpServers ?? {})) rows.push({ name, scope: 'local', summary: serverSummary(spec) });
    const mcpJson = await readTextIfExists(path.join(dir, '.mcp.json')).catch(() => null);
    if (mcpJson) {
      try {
        for (const [name, spec] of Object.entries(JSON.parse(mcpJson).mcpServers ?? {})) rows.push({ name, scope: 'project', summary: serverSummary(spec) });
      } catch {
        /* a broken .mcp.json is shown by the CLI's own health line */
      }
    }
    if (q.health !== '1') return { dir, servers: rows, health: null };
    try {
      const { servers } = await mcpList(dir);
      return { dir, servers: rows, health: servers };
    } catch (e) {
      return { dir, servers: rows, health: null, error: String((e as Error).message).slice(0, 400) };
    }
  });

  app.post('/api/setup/mcp', async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, any>;
    try {
      const dir = await safePath(String(body.dir ?? ''));
      const scope = body.scope === 'project' || body.scope === 'local' ? body.scope : 'user';
      const args = typeof body.args === 'string' ? body.args.split(/\s+/).filter(Boolean) : Array.isArray(body.args) ? body.args.map(String) : [];
      const env: Record<string, string> = {};
      for (const line of String(body.env ?? '').split('\n')) {
        const at = line.indexOf('=');
        if (at > 0) env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
      const output = await mcpAdd(
        { name: String(body.name ?? ''), scope, transport: body.transport, command: body.command, args, url: body.url, env } as any,
        dir,
      );
      return { ok: true, output };
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message).slice(0, 600) });
    }
  });

  app.delete('/api/setup/mcp', async (req, reply) => {
    const body = (req.body ?? {}) as { dir?: string; name?: string; scope?: string };
    try {
      const dir = await safePath(String(body.dir ?? ''));
      const scope = body.scope === 'project' || body.scope === 'local' ? body.scope : 'user';
      return { ok: true, output: await mcpRemove(String(body.name ?? ''), scope, dir) };
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message).slice(0, 600) });
    }
  });

  // What the latest session in this folder (or under it) actually loaded: the CLI reports
  // it in its init message, which the console stores as `chat.started`.
  app.get('/api/setup/loaded', async (req, reply) => {
    let dir: string;
    try {
      dir = await safePath(String((req.query as { dir?: string }).dir ?? ''));
    } catch (e) {
      return reply.code(400).send({ error: String((e as Error).message) });
    }
    const row = rawDb()
      .prepare(
        `SELECT e.payload, e.ts, c.cwd, c.title FROM events e JOIN chats c ON c.chat_id = e.chat_id
         WHERE e.type = 'chat.started' AND (c.cwd = ? OR substr(c.cwd, 1, ?) = ?) ORDER BY e.id DESC LIMIT 1`,
      )
      .get(dir, dir.length + 1, dir + '/') as { payload: string; ts: number; cwd: string; title: string | null } | undefined;
    if (!row) return { found: false };
    let init: any = {};
    try {
      init = JSON.parse(row.payload)?.init ?? {};
    } catch {}
    const names = (v: unknown) =>
      Array.isArray(v) ? v.map((x: any) => (typeof x === 'string' ? x : x?.name)).filter((x: unknown): x is string => typeof x === 'string') : [];
    return {
      found: true,
      at: row.ts,
      cwd: row.cwd,
      chatTitle: row.title,
      model: init.model ?? null,
      permissionMode: init.permissionMode ?? null,
      version: init.claude_code_version ?? null,
      tools: names(init.tools),
      mcpServers: Array.isArray(init.mcp_servers) ? init.mcp_servers.map((s: any) => ({ name: String(s?.name), status: String(s?.status ?? '') })) : [],
      skills: names(init.skills),
      agents: names(init.agents),
      slashCommands: names(init.slash_commands),
      plugins: Array.isArray(init.plugins) ? init.plugins.map((p: any) => String(p?.name ?? p)) : [],
    };
  });
}
