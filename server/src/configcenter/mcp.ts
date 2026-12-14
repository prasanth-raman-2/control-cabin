import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { config } from '../config.js';

const exec = promisify(execFile);

const claudeEnv = {
  ...process.env,
  PATH: `${path.join(config.home, '.local', 'bin')}:${process.env.PATH ?? ''}`,
};

/** `cwd`: the folder the CLI runs in — project (.mcp.json) and local scopes belong to it. */
async function claudeCli(args: string[], timeoutMs = 120_000, cwd: string = config.home): Promise<string> {
  const { stdout, stderr } = await exec(config.claudeBin, args, {
    env: claudeEnv,
    timeout: timeoutMs,
    cwd,
    maxBuffer: 4 * 1024 * 1024,
  });
  return stdout + (stderr ? `\n${stderr}` : '');
}

export interface McpServerRow {
  name: string;
  spec: string;
  status: string;
}

/** `claude mcp list` — the CLI owns ~/.claude.json, so user-scope changes go through it. */
export async function mcpList(cwd?: string): Promise<{ raw: string; servers: McpServerRow[] }> {
  const raw = await claudeCli(['mcp', 'list'], 120_000, cwd);
  const servers: McpServerRow[] = [];
  for (const line of raw.split('\n')) {
    const m = line.match(/^(\S[^:]*): (.*) - (.+)$/);
    if (m) servers.push({ name: m[1].trim(), spec: m[2].trim(), status: m[3].trim() });
  }
  return { raw, servers };
}

export interface McpAddParams {
  name: string;
  scope?: 'user' | 'project' | 'local';
  transport?: 'stdio' | 'http' | 'sse';
  url?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
}

export async function mcpAdd(p: McpAddParams, cwd?: string): Promise<string> {
  if (!/^[a-zA-Z0-9._-]+$/.test(p.name)) throw new Error('bad server name');
  const args = ['mcp', 'add', '--scope', p.scope ?? 'user'];
  for (const [k, v] of Object.entries(p.env ?? {})) {
    if (!/^[A-Z0-9_]+$/.test(k)) throw new Error(`bad env key ${k}`);
    args.push('--env', `${k}=${v}`);
  }
  if (p.transport && p.transport !== 'stdio') {
    args.push('--transport', p.transport, p.name, p.url ?? '');
  } else {
    if (!p.command) throw new Error('command required for stdio server');
    args.push(p.name, '--', p.command, ...(p.args ?? []));
  }
  return claudeCli(args, 120_000, cwd);
}

export async function mcpRemove(name: string, scope: 'user' | 'project' | 'local' = 'user', cwd?: string): Promise<string> {
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new Error('bad server name');
  return claudeCli(['mcp', 'remove', '--scope', scope, name], 120_000, cwd);
}
