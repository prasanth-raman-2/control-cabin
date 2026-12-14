import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from './config.js';

const COOKIE = 'cc_session';
let tokens = new Set<string>();
let passwordHash = config.passwordHash;

async function persistTokens() {
  await fs.mkdir(config.confDir, { recursive: true });
  await fs.writeFile(config.sessionsFile, JSON.stringify([...tokens]), { mode: 0o600 });
}

export async function initAuth(): Promise<void> {
  try {
    tokens = new Set(JSON.parse(await fs.readFile(config.sessionsFile, 'utf8')));
  } catch {
    tokens = new Set();
  }
  if (!passwordHash) {
    // First run: generate a password, print it once, persist only the hash.
    const pw = randomBytes(9).toString('base64url');
    passwordHash = await argon2.hash(pw);
    await fs.appendFile(config.envFile, `APP_PASSWORD_HASH=${passwordHash}\n`, { mode: 0o600 });
    // eslint-disable-next-line no-console
    console.log(`\n========================================\n First-run login password: ${pw}\n (stored only as a hash; run "node dist/set-password.js <new>" to change)\n========================================\n`);
  }
}

/** Swap the live hash after the settings page rewrites the env file (no restart, tokens survive). */
export function setPasswordHash(h: string): void {
  passwordHash = h;
}

export function isAuthed(req: FastifyRequest): boolean {
  const c = req.cookies?.[COOKIE];
  return !!c && tokens.has(c);
}

/** The same check for a raw Node request (a WebSocket upgrade the console proxies itself, never routed through Fastify). */
export function isAuthedRaw(cookieHeader: string | undefined): boolean {
  for (const part of (cookieHeader ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE) {
      const value = decodeURIComponent(part.slice(at + 1).trim());
      if (tokens.has(value)) return true;
    }
  }
  return false;
}

/** The console's own session cookie name — stripped before a request is passed to VS Code. */
export const SESSION_COOKIE = COOKIE;

export function registerAuthRoutes(app: FastifyInstance): void {
  app.post('/api/login', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req, reply) => {
    const body = req.body as { password?: string };
    if (!body?.password || !(await argon2.verify(passwordHash, body.password))) {
      return reply.code(401).send({ error: 'invalid password' });
    }
    const token = randomBytes(32).toString('hex');
    tokens.add(token);
    await persistTokens();
    reply.setCookie(COOKIE, token, { path: '/', httpOnly: true, sameSite: 'lax', maxAge: 60 * 60 * 24 * 30 });
    return { ok: true };
  });

  app.post('/api/logout', async (req, reply) => {
    const c = req.cookies?.[COOKIE];
    if (c) {
      tokens.delete(c);
      await persistTokens();
    }
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/me', async (req) => ({ authed: isAuthed(req) }));

  // Everything under /api except login/logout/me requires auth.
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (['/api/login', '/api/logout', '/api/me'].includes(req.url.split('?')[0])) return;
    if (!isAuthed(req)) return reply.code(401).send({ error: 'unauthorized' });
  });
}
