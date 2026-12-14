import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../config.js';
import { userPaths, projPaths, projectDir, safeName } from './paths.js';
import { readTextIfExists, writeFileSafe, deleteFileSafe, updateJsonFile } from '../lib/files.js';
import { listMemory, readMemory, writeMemory, deleteMemory } from './memory.js';
import { mcpList, mcpAdd, mcpRemove } from './mcp.js';

const settingsSchema = z
  .object({
    permissions: z
      .object({
        allow: z.array(z.string()).optional(),
        deny: z.array(z.string()).optional(),
        ask: z.array(z.string()).optional(),
        defaultMode: z.string().optional(),
      })
      .passthrough()
      .optional(),
    env: z.record(z.string(), z.string()).optional(),
    hooks: z.record(z.string(), z.any()).optional(),
    model: z.string().optional(),
  })
  .passthrough(); // unknown keys always preserved

function settingsPath(scope: string, dir?: string): string {
  if (scope === 'user') return userPaths.settings;
  if (!dir) throw new Error('dir required for project scopes');
  const p = projPaths(dir);
  if (scope === 'project') return p.settings;
  if (scope === 'local') return p.settingsLocal;
  throw new Error('bad scope');
}

/** Markdown-file group helper (skills dir of SKILL.md folders, or flat agents dir). */
async function listMd(dir: string, nested: boolean): Promise<{ name: string; path: string }[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const out: { name: string; path: string }[] = [];
  for (const e of entries) {
    if (nested && e.isDirectory()) {
      const skillMd = path.join(dir, e.name, 'SKILL.md');
      if (await readTextIfExists(skillMd)) out.push({ name: e.name, path: skillMd });
    } else if (!nested && e.isFile() && e.name.endsWith('.md')) {
      out.push({ name: e.name.replace(/\.md$/, ''), path: path.join(dir, e.name) });
    }
  }
  return out;
}

/**
 * Skills the CLI installs and owns, as opposed to the hand-made ones in `skills/`:
 * a plugin's skills (under `plugins/cache/…`) and the skills claude.ai syncs into
 * `skills/synced/<bucket>/`. A machine whose every skill came from a plugin used
 * to show an empty Skills tab. Read-only here: the CLI rewrites these files on
 * the next plugin update or sync, so an edit would silently vanish.
 */
interface ManagedSkill {
  name: string;
  path: string;
  /** the plugin's name, or `claude.ai` for synced skills */
  source: string;
  enabled: boolean;
}

const isFile = (p: string) => fs.stat(p).then((s) => s.isFile(), () => false);
const subdirs = async (d: string) =>
  (await fs.readdir(d, { withFileTypes: true }).catch(() => []))
    .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => path.join(d, e.name));

/** A plugin's skill folders: the default `skills/`, plus whatever its manifest's `skills` field names. */
async function pluginSkillDirs(installPath: string): Promise<string[]> {
  const root = path.resolve(installPath);
  const candidates = [path.join(root, 'skills')];
  const manifest = await readTextIfExists(path.join(root, '.claude-plugin', 'plugin.json')).catch(() => null);
  try {
    const declared = manifest ? (JSON.parse(manifest) as { skills?: unknown }).skills : undefined;
    for (const rel of Array.isArray(declared) ? declared : typeof declared === 'string' ? [declared] : []) {
      if (typeof rel !== 'string') continue;
      const abs = path.resolve(root, rel);
      // a manifest is third-party data: never follow it out of the plugin's own folder
      if (abs === root || abs.startsWith(root + path.sep)) candidates.push(abs);
    }
  } catch {
    // an unreadable manifest still leaves the default skills/ folder
  }
  const out = new Set<string>();
  for (const c of candidates) {
    // a named path may be one skill (has SKILL.md) or a folder of them
    if (await isFile(path.join(c, 'SKILL.md'))) out.add(c);
    else for (const d of await subdirs(c)) if (await isFile(path.join(d, 'SKILL.md'))) out.add(d);
  }
  return [...out];
}

async function readJson(p: string): Promise<any> {
  try {
    return JSON.parse((await readTextIfExists(p)) ?? '{}');
  } catch {
    return {};
  }
}

async function pluginSkills(dir?: string): Promise<ManagedSkill[]> {
  const installed = await readJson(path.join(config.claudeDir, 'plugins', 'installed_plugins.json'));
  const enabled: Record<string, unknown> = { ...((await readJson(userPaths.settings)).enabledPlugins ?? {}) };
  const project = dir ? projectDir(dir) : null;
  if (dir) {
    // a folder's own settings can switch a plugin on or off for that folder
    for (const p of [projPaths(dir).settings, projPaths(dir).settingsLocal]) Object.assign(enabled, (await readJson(p)).enabledPlugins ?? {});
  }
  const out: ManagedSkill[] = [];
  const plugins = installed?.plugins && typeof installed.plugins === 'object' ? installed.plugins : {};
  for (const [key, installs] of Object.entries(plugins)) {
    if (!Array.isArray(installs)) continue;
    const source = key.split('@')[0];
    for (const inst of installs) {
      if (typeof inst?.installPath !== 'string') continue;
      // a project- or local-scope install only applies inside its own folder
      if (inst.scope !== 'user' && (!project || path.resolve(String(inst.projectPath ?? '')) !== project)) continue;
      for (const d of await pluginSkillDirs(inst.installPath)) {
        out.push({ name: `${source}:${path.basename(d)}`, path: path.join(d, 'SKILL.md'), source, enabled: enabled[key] !== false });
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** `skills/synced/<bucket>/<name>/SKILL.md`. Buckets repeat names; the most recently synced copy wins. */
async function syncedSkills(): Promise<ManagedSkill[]> {
  const buckets = await subdirs(path.join(userPaths.skillsDir, 'synced'));
  const dated = await Promise.all(buckets.map(async (b) => ({ b, t: (await fs.stat(b).catch(() => null))?.mtimeMs ?? 0 })));
  const seen = new Map<string, ManagedSkill>();
  for (const { b } of dated.sort((x, y) => y.t - x.t)) {
    for (const d of await subdirs(b)) {
      const name = path.basename(d);
      const p = path.join(d, 'SKILL.md');
      if (!seen.has(name) && (await isFile(p))) seen.set(name, { name, path: p, source: 'claude.ai', enabled: true });
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function registerConfigRoutes(app: FastifyInstance): void {
  // ---------- settings ----------
  app.get('/api/config/settings', async (req) => {
    const { scope = 'user', dir } = req.query as { scope?: string; dir?: string };
    const p = settingsPath(scope, dir);
    const raw = await readTextIfExists(p);
    return { path: p, exists: raw !== null, content: raw ?? '{}' };
  });

  app.put('/api/config/settings', async (req) => {
    const { scope = 'user', dir, content } = req.body as { scope?: string; dir?: string; content: string };
    const parsed = JSON.parse(content); // syntax check
    settingsSchema.parse(parsed); // shape check (passthrough keeps unknowns)
    const p = settingsPath(scope, dir);
    await writeFileSafe(p, JSON.stringify(parsed, null, 2) + '\n');
    return { ok: true, path: p };
  });

  app.patch('/api/config/settings', async (req) => {
    const { scope = 'user', dir, patch } = req.body as { scope?: string; dir?: string; patch: Record<string, unknown> };
    const p = settingsPath(scope, dir);
    const obj = await updateJsonFile(p, (o) => {
      for (const [k, v] of Object.entries(patch)) {
        if (v === null) delete o[k];
        else o[k] = v;
      }
    });
    return { ok: true, path: p, content: JSON.stringify(obj, null, 2) };
  });

  // ---------- CLAUDE.md & rules ----------
  app.get('/api/config/claudemd', async (req) => {
    const { dir } = req.query as { dir?: string };
    const files: { id: string; path: string; exists: boolean; content: string | null }[] = [];
    const push = async (id: string, p: string) => {
      const content = await readTextIfExists(p);
      files.push({ id, path: p, exists: content !== null, content });
    };
    await push('user', userPaths.claudeMd);
    if (dir) {
      const p = projPaths(dir);
      await push('project', p.claudeMd);
      await push('project-dot', p.dotClaudeMd);
      await push('local', p.claudeLocalMd);
      const rules = await fs.readdir(p.rulesDir, { recursive: true }).catch(() => [] as string[]);
      for (const r of rules as string[]) {
        if (r.endsWith('.md')) await push(`rule:${r}`, path.join(p.rulesDir, r));
      }
    }
    return files;
  });

  app.put('/api/config/file', async (req) => {
    const { path: p, content } = req.body as { path: string; content: string };
    await writeFileSafe(p, content);
    return { ok: true };
  });

  app.delete('/api/config/file', async (req) => {
    const { path: p } = req.body as { path: string };
    await deleteFileSafe(p);
    return { ok: true };
  });

  // ---------- skills ----------
  app.get('/api/config/skills', async (req) => {
    const { dir } = req.query as { dir?: string };
    const user = await listMd(userPaths.skillsDir, true);
    const project = dir ? await listMd(projPaths(dir).skillsDir, true) : [];
    const [plugin, synced] = await Promise.all([pluginSkills(dir), syncedSkills()]);
    return { user, project, plugin, synced };
  });

  app.get('/api/config/skills/read', async (req) => {
    const { path: p } = req.query as { path: string };
    const content = await readTextIfExists(p);
    if (content === null) throw new Error('not found');
    const skillDir = path.dirname(p);
    const files = (await fs.readdir(skillDir, { recursive: true }).catch(() => [] as string[])) as string[];
    return { path: p, content, files: files.filter((f) => f !== 'SKILL.md') };
  });

  app.post('/api/config/skills', async (req) => {
    const { scope = 'user', dir, name, content } = req.body as { scope?: string; dir?: string; name: string; content: string };
    const base = scope === 'user' ? userPaths.skillsDir : projPaths(dir!).skillsDir;
    const p = path.join(base, safeName(name), 'SKILL.md');
    await writeFileSafe(p, content);
    return { ok: true, path: p };
  });

  app.delete('/api/config/skills', async (req) => {
    const { path: p } = req.body as { path: string };
    if (path.basename(p) !== 'SKILL.md') throw new Error('expected a SKILL.md path');
    const skillDir = path.dirname(p);
    // guard: only delete inside a skills dir
    if (!skillDir.includes(`${path.sep}skills${path.sep}`)) throw new Error('not a skill dir');
    await deleteFileSafe(p); // refuses CLI-owned (plugin / synced) skills before the rm below can run
    await fs.rm(skillDir, { recursive: true, force: true });
    return { ok: true };
  });

  // ---------- agents ----------
  app.get('/api/config/agents', async (req) => {
    const { dir } = req.query as { dir?: string };
    const user = await listMd(userPaths.agentsDir, false);
    const project = dir ? await listMd(projPaths(dir).agentsDir, false) : [];
    return { user, project };
  });

  app.post('/api/config/agents', async (req) => {
    const { scope = 'user', dir, name, content } = req.body as { scope?: string; dir?: string; name: string; content: string };
    const base = scope === 'user' ? userPaths.agentsDir : projPaths(dir!).agentsDir;
    const p = path.join(base, `${safeName(name)}.md`);
    await writeFileSafe(p, content);
    return { ok: true, path: p };
  });

  // ---------- memory ----------
  app.get('/api/config/memory/:projectId', async (req) => listMemory((req.params as any).projectId));
  app.get('/api/config/memory/:projectId/file', async (req) =>
    readMemory((req.params as any).projectId, (req.query as any).file),
  );
  app.put('/api/config/memory/:projectId/file', async (req) => {
    const { file, content } = req.body as { file: string; content: string };
    await writeMemory((req.params as any).projectId, file, content);
    return { ok: true };
  });
  app.delete('/api/config/memory/:projectId/file', async (req) => {
    const { file } = req.body as { file: string };
    await deleteMemory((req.params as any).projectId, file);
    return { ok: true };
  });

  // ---------- MCP ----------
  app.get('/api/config/mcp', async () => mcpList());
  app.post('/api/config/mcp', async (req) => ({ output: await mcpAdd(req.body as any) }));
  app.delete('/api/config/mcp', async (req) => {
    const { name, scope } = req.body as { name: string; scope?: 'user' | 'project' | 'local' };
    return { output: await mcpRemove(name, scope) };
  });
  app.get('/api/config/mcpjson', async (req) => {
    const { dir } = req.query as { dir: string };
    const p = projPaths(dir).mcpJson;
    const raw = await readTextIfExists(p);
    return { path: p, exists: raw !== null, content: raw ?? '{\n  "mcpServers": {}\n}' };
  });
  app.put('/api/config/mcpjson', async (req) => {
    const { dir, content } = req.body as { dir: string; content: string };
    JSON.parse(content);
    const p = projPaths(dir).mcpJson;
    await writeFileSafe(p, content);
    return { ok: true, path: p };
  });
}
