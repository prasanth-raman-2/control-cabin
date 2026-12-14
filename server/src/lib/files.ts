import { promises as fs } from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const BACKUP_KEEP = 5;

/** Paths the config API may touch. Everything else is refused. */
export function assertEditable(p: string): string {
  const abs = path.resolve(p);
  const home = config.home;
  const allowedPrefixes = [
    path.join(config.claudeDir, 'settings.json'),
    path.join(config.claudeDir, 'CLAUDE.md'),
    path.join(config.claudeDir, 'skills') + path.sep,
    path.join(config.claudeDir, 'agents') + path.sep,
    path.join(config.claudeDir, 'commands') + path.sep,
    path.join(config.claudeDir, 'projects') + path.sep, // memory files only, checked below
  ];
  const forbidden = ['.credentials.json', 'sessions', 'daemon', 'ide', 'history.jsonl', 'file-history'];
  if (forbidden.some((f) => abs.includes(path.sep + f))) throw new Error(`refusing to touch ${abs}`);
  // the CLI owns plugin installs and claude.ai-synced skills, and rewrites them on the
  // next update or sync — the Skills tab shows them read-only, and so does the API
  const cliOwned = [path.join(config.claudeDir, 'plugins') + path.sep, path.join(config.claudeDir, 'skills', 'synced') + path.sep];
  if (cliOwned.some((pre) => abs.startsWith(pre))) throw new Error(`managed by the Claude CLI, read-only: ${abs}`);
  // project-scope files: <anything under home>/.claude/*  or CLAUDE.md / CLAUDE.local.md / .mcp.json in a project dir
  const base = path.basename(abs);
  const inHome = abs.startsWith(home + path.sep);
  const projectFile =
    inHome &&
    (abs.includes(path.sep + '.claude' + path.sep) ||
      base === 'CLAUDE.md' ||
      base === 'CLAUDE.local.md' ||
      base === '.mcp.json');
  const userFile = allowedPrefixes.some((pre) => abs === pre || abs.startsWith(pre));
  if (userFile && abs.startsWith(path.join(config.claudeDir, 'projects') + path.sep)) {
    // inside ~/.claude/projects only the memory/ subtree is editable
    if (!abs.includes(path.sep + 'memory' + path.sep)) throw new Error(`only memory files are editable under projects/: ${abs}`);
  }
  if (!userFile && !projectFile) throw new Error(`path not editable: ${abs}`);
  return abs;
}

export async function readTextIfExists(p: string): Promise<string | null> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch (e: any) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

/** Atomic write (tmp + rename) with rolling backups next to the file. */
export async function writeFileSafe(p: string, content: string): Promise<void> {
  const abs = assertEditable(p);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  const prev = await readTextIfExists(abs);
  if (prev !== null && prev !== content) {
    const bak = `${abs}.bak.${Date.now()}`;
    await fs.writeFile(bak, prev, 'utf8');
    const dir = path.dirname(abs);
    const base = path.basename(abs);
    const baks = (await fs.readdir(dir)).filter((f) => f.startsWith(base + '.bak.')).sort();
    for (const old of baks.slice(0, Math.max(0, baks.length - BACKUP_KEEP))) {
      await fs.unlink(path.join(dir, old)).catch(() => {});
    }
  }
  const tmp = `${abs}.tmp.${process.pid}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, abs);
}

export async function deleteFileSafe(p: string): Promise<void> {
  const abs = assertEditable(p);
  await fs.rm(abs, { force: true });
}

/** Read-modify-write on a JSON file preserving unknown keys. */
export async function updateJsonFile(p: string, mutate: (obj: any) => void): Promise<any> {
  const raw = await readTextIfExists(p);
  const obj = raw ? JSON.parse(raw) : {};
  mutate(obj);
  await writeFileSafe(p, JSON.stringify(obj, null, 2) + '\n');
  return obj;
}
