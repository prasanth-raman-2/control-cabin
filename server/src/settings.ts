import argon2 from 'argon2';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import { config } from './config.js';
import { setPasswordHash } from './auth.js';

const exec = promisify(execFile);

/** Only these units may ever be named on a systemctl command line. */
const UNITS = ['claude-console', 'claude-chrome', 'xvfb', 'x11vnc', 'novnc', 'desktop-vnc', 'desktop-novnc'] as const;
type Unit = (typeof UNITS)[number];

/** Started in this order for "VNC on", stopped in reverse for "VNC off". */
const VNC_UNITS: Unit[] = ['xvfb', 'x11vnc', 'novnc'];

/** BETA: streams the server's REAL desktop (:0) — full computer control. Off by default. */
const DESKTOP_UNITS: Unit[] = ['desktop-vnc', 'desktop-novnc'];

const ACTIONS = ['start', 'stop', 'restart'] as const;
type Action = (typeof ACTIONS)[number];

const HIDDEN_KEY = 'APP_PASSWORD_HASH';
const KEY_RE = /^[A-Z][A-Z0-9_]*$/;
const ENV_LINE_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// env file (~/.config/claude-console/env, mode 600)
// ---------------------------------------------------------------------------

async function readEnvLines(): Promise<string[]> {
  let raw: string;
  try {
    raw = await fs.readFile(config.envFile, 'utf8');
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
  const lines = raw.split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Atomic rewrite; the tmp file carries the 600 mode through the rename. */
async function writeEnvLines(lines: string[]): Promise<void> {
  await fs.mkdir(config.confDir, { recursive: true });
  const tmp = path.join(config.confDir, `.env.tmp.${process.pid}`);
  await fs.writeFile(tmp, lines.join('\n') + '\n', { mode: 0o600 });
  await fs.rename(tmp, config.envFile);
}

/** Replace the first `KEY=` line in place (order preserved) or append it. */
async function setEnvKey(key: string, value: string): Promise<void> {
  const lines = await readEnvLines();
  const prefix = `${key}=`;
  const idx = lines.findIndex((l) => l.startsWith(prefix));
  if (idx >= 0) {
    lines[idx] = `${key}=${value}`;
    // drop any later duplicates of the same key
    for (let i = lines.length - 1; i > idx; i--) if (lines[i].startsWith(prefix)) lines.splice(i, 1);
  } else {
    lines.push(`${key}=${value}`);
  }
  await writeEnvLines(lines);
}

async function deleteEnvKey(key: string): Promise<boolean> {
  const lines = await readEnvLines();
  const prefix = `${key}=`;
  const kept = lines.filter((l) => !l.startsWith(prefix));
  if (kept.length === lines.length) return false;
  await writeEnvLines(kept);
  return true;
}

function maskValue(value: string): string {
  return `…${value.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// systemd --user
// ---------------------------------------------------------------------------

function assertUnit(unit: unknown): Unit {
  if (typeof unit !== 'string' || !(UNITS as readonly string[]).includes(unit)) throw new Error('unknown unit');
  return unit as Unit;
}

/** Never throws: `is-active` exits non-zero for inactive units, which is not an error here. */
async function systemctl(args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await exec('systemctl', ['--user', ...args], { timeout: 20_000 });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (e: unknown) {
    const r = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, stdout: String(r.stdout ?? '').trim(), stderr: String(r.stderr ?? r.message ?? '').trim() };
  }
}

async function isActive(unit: Unit): Promise<boolean> {
  const { stdout } = await systemctl(['is-active', unit]);
  return stdout === 'active';
}

async function runAction(unit: Unit, action: Action): Promise<void> {
  const r = await systemctl([action, unit]);
  if (!r.ok) throw new Error(r.stderr || `systemctl ${action} ${unit} failed`);
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------

export function registerSettingsRoutes(app: FastifyInstance): void {
  // ---------- security ----------
  app.post('/api/settings/password', async (req, reply) => {
    const { password } = (req.body ?? {}) as { password?: string };
    if (typeof password !== 'string' || password.length < 8) {
      return reply.code(400).send({ error: 'password must be at least 8 characters' });
    }
    const hash = await argon2.hash(password);
    await setEnvKey(HIDDEN_KEY, hash);
    setPasswordHash(hash); // live swap; existing session tokens stay valid
    return { ok: true };
  });

  // ---------- env / API keys ----------
  app.get('/api/settings/env', async () => {
    const out: { key: string; masked: string }[] = [];
    for (const line of await readEnvLines()) {
      const m = ENV_LINE_RE.exec(line);
      if (!m) continue;
      out.push({ key: m[1], masked: m[1] === HIDDEN_KEY ? '(set)' : maskValue(m[2]) });
    }
    return out;
  });

  app.put('/api/settings/env', async (req, reply) => {
    const { key, value } = (req.body ?? {}) as { key?: string; value?: string };
    if (typeof key !== 'string' || !KEY_RE.test(key)) return reply.code(400).send({ error: 'bad key' });
    if (key === HIDDEN_KEY) return reply.code(400).send({ error: 'use /api/settings/password' });
    // every chat inherits the env file: this key would silently switch Claude Code from the subscription to API billing
    if (key === 'ANTHROPIC_API_KEY') return reply.code(400).send({ error: 'ANTHROPIC_API_KEY would move every chat to API billing; the API fallback reads CONSOLE_FALLBACK_API_KEY' });
    if (typeof value !== 'string' || value.includes('\n')) return reply.code(400).send({ error: 'bad value' });
    await setEnvKey(key, value);
    return { ok: true };
  });

  app.delete('/api/settings/env', async (req, reply) => {
    const { key } = (req.body ?? {}) as { key?: string };
    if (typeof key !== 'string' || !KEY_RE.test(key)) return reply.code(400).send({ error: 'bad key' });
    if (key === HIDDEN_KEY) return reply.code(400).send({ error: 'refusing to delete the password hash' });
    const removed = await deleteEnvKey(key);
    return { ok: true, removed };
  });

  // ---------- services ----------
  app.get('/api/settings/services', async () => {
    const rows: { unit: Unit; active: boolean }[] = [];
    for (const unit of UNITS) rows.push({ unit, active: await isActive(unit) });
    return rows;
  });

  app.post('/api/settings/services', async (req, reply) => {
    const { unit, action } = (req.body ?? {}) as { unit?: string; action?: string };
    if (typeof action !== 'string' || !(ACTIONS as readonly string[]).includes(action)) {
      return reply.code(400).send({ error: 'bad action' });
    }
    let u: Unit;
    try {
      u = assertUnit(unit);
    } catch (e: unknown) {
      return reply.code(400).send({ error: errMessage(e) });
    }
    try {
      await runAction(u, action as Action);
    } catch (e: unknown) {
      return reply.code(500).send({ error: errMessage(e) });
    }
    return { ok: true, unit: u, active: await isActive(u) };
  });

  // ---------- vnc (xvfb + x11vnc + novnc as one switch) ----------
  app.get('/api/settings/vnc', async () => ({ on: await isActive('novnc') }));

  app.post('/api/settings/vnc', async (req, reply) => {
    const { on } = (req.body ?? {}) as { on?: boolean };
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on must be a boolean' });
    const order = on ? VNC_UNITS : [...VNC_UNITS].reverse();
    try {
      for (const unit of order) await runAction(unit, on ? 'start' : 'stop');
    } catch (e: unknown) {
      return reply.code(500).send({ error: errMessage(e) });
    }
    return { ok: true, on: await isActive('novnc') };
  });

  // ---------- desktop control (BETA: real display :0 → web; not persisted across reboots) ----------
  app.get('/api/settings/desktop', async () => ({ on: await isActive('desktop-novnc') }));

  app.post('/api/settings/desktop', async (req, reply) => {
    const { on } = (req.body ?? {}) as { on?: boolean };
    if (typeof on !== 'boolean') return reply.code(400).send({ error: 'on must be a boolean' });
    const order = on ? DESKTOP_UNITS : [...DESKTOP_UNITS].reverse();
    try {
      for (const unit of order) await runAction(unit, on ? 'start' : 'stop');
    } catch (e: unknown) {
      return reply.code(500).send({ error: errMessage(e) });
    }
    return { ok: true, on: await isActive('desktop-novnc') };
  });
}
