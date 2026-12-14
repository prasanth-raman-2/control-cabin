import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { denied, safePath } from './fileview.js';

/**
 * Read-mostly git for the Changes review screen.
 *
 * Every path the client sends goes through `safePath()` (the file APIs' jail),
 * git always runs as `execFile('git', ['-C', repo, …])` — never a shell — and
 * with an environment that keeps it from taking `index.lock` on a status
 * (GIT_OPTIONAL_LOCKS=0), from prompting, and from reading a pathspec as a glob.
 * The one write is `POST /api/git/discard`, which reverts a single file.
 */

const GIT_BIN = 'git';

/** status: a dirty repo with tens of thousands of untracked files still fits */
const STATUS_MAX_BUFFER = 16 * 1024 * 1024;
const STATUS_TIMEOUT_MS = 20_000;
/** a single file's diff is capped here and comes back `truncated` */
const DIFF_MAX_BYTES = 1024 * 1024;
const DIFF_TIMEOUT_MS = 15_000;
/** untracked files larger than this are not even read for a diff */
const UNTRACKED_DIFF_MAX_FILE = 8 * 1024 * 1024;
const SMALL_TIMEOUT_MS = 8_000;

/** repo discovery bounds: how wide the folder scan may go */
const REPO_SCAN_MAX_DIRS = 2000;
const REPO_SCAN_MAX_REPOS = 200;
const REPO_STATUS_CONCURRENCY = 6;
/** never descended into when looking for nested repos at depth 2 */
const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', '__pycache__', 'venv', 'Library']);

// ---------------------------------------------------------------------------
// running git
// ---------------------------------------------------------------------------

/**
 * `-c` overrides that make output predictable and keep repo config from running
 * anything: fsmonitor hooks are off, paths are not octal-quoted, no colour.
 */
const GIT_GLOBAL_ARGS = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', '-c', 'color.ui=never'];

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    // a status must never take index.lock (and race a running agent's commit)
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    // a file literally named `*.ts` is that file, not a glob
    GIT_LITERAL_PATHSPECS: '1',
    GIT_PAGER: 'cat',
    // "Binary files … differ" is matched below; keep git's messages untranslated
    LC_MESSAGES: 'C',
  };
  delete env.LC_ALL;
  delete env.LANGUAGE;
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  delete env.GIT_INDEX_FILE;
  return env;
}

interface GitRun {
  /** process exit code (0 on success) */
  code: number;
  stdout: Buffer;
  stderr: string;
  /** stdout hit `maxBuffer`; the process was killed and stdout is partial */
  overflow: boolean;
}

class GitError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** First line of git's stderr, without the `fatal: ` noise — what the UI shows. */
function gitMessage(stderr: string, fallback: string): string {
  const line = stderr
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l !== '' && !l.startsWith('hint:'));
  return line ? line.replace(/^(fatal|error):\s*/, '') : fallback;
}

/**
 * Run git in `repo`. Resolves for any exit code listed in `okCodes` (default
 * just 0) and for a maxBuffer overflow (flagged); rejects on anything else.
 */
function runGit(
  repo: string,
  args: string[],
  opts: { timeoutMs?: number; maxBuffer?: number; okCodes?: number[] } = {},
): Promise<GitRun> {
  const okCodes = opts.okCodes ?? [0];
  return new Promise((resolve, reject) => {
    execFile(
      GIT_BIN,
      [...GIT_GLOBAL_ARGS, '-C', repo, ...args],
      {
        encoding: 'buffer',
        env: gitEnv(),
        timeout: opts.timeoutMs ?? SMALL_TIMEOUT_MS,
        maxBuffer: opts.maxBuffer ?? 1024 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const out = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
        const errText = (Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '')).toString('utf8');
        if (!err) return resolve({ code: 0, stdout: out, stderr: errText, overflow: false });
        const e = err as NodeJS.ErrnoException & { code?: string | number; killed?: boolean; signal?: string | null };
        if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return resolve({ code: 0, stdout: out, stderr: errText, overflow: true });
        }
        if (e.code === 'ENOENT') return reject(new GitError('git is not installed on the server', 500));
        if (e.killed || e.signal) return reject(new GitError(`git ${args[0]} timed out`, 504));
        if (typeof e.code === 'number' && okCodes.includes(e.code)) {
          return resolve({ code: e.code, stdout: out, stderr: errText, overflow: false });
        }
        reject(new GitError(gitMessage(errText, `git ${args[0]} failed`)));
      },
    );
  });
}

/** Run `fn` over `items` with at most `limit` in flight; results keep their order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// paths
// ---------------------------------------------------------------------------

function within(abs: string, root: string): boolean {
  return abs === root || abs.startsWith(root + path.sep);
}

/**
 * The work tree that contains `dir` (its toplevel), or null when `dir` is not
 * inside one. The toplevel itself must pass the jail too — a repo rooted above
 * $HOME is not something this API may touch.
 */
async function toplevelOf(dir: string): Promise<string | null> {
  let run: GitRun;
  try {
    run = await runGit(dir, ['rev-parse', '--is-inside-work-tree', '--show-toplevel'], { okCodes: [0, 128] });
  } catch {
    return null;
  }
  if (run.code !== 0) return null;
  const [inside, top] = run.stdout.toString('utf8').split('\n');
  if (inside?.trim() !== 'true' || !top?.trim()) return null;
  try {
    return await safePath(top.trim());
  } catch {
    return null;
  }
}

/** A client-supplied repo path → the jailed, resolved work-tree toplevel. */
async function resolveRepo(raw: unknown): Promise<string> {
  if (typeof raw !== 'string' || raw.trim() === '') throw new GitError('repo required');
  let abs: string;
  try {
    abs = await safePath(raw);
  } catch (e: unknown) {
    throw new GitError(errMessage(e));
  }
  const st = await fs.stat(abs).catch(() => null);
  if (!st?.isDirectory()) throw new GitError('repo is not a directory');
  const top = await toplevelOf(abs);
  if (!top) throw new GitError(`not a git work tree: ${abs}`);
  return top;
}

/**
 * A client-supplied repo-relative file path, checked lexically (no `..`, not
 * absolute, no NUL) and then by location: its parent directory, with symlinks
 * resolved, must still sit inside the repo and inside the file jail.
 * Returns the repo-relative path in git's form (forward slashes) and the
 * lexical absolute path (the leaf is NOT resolved — a symlink stays a link).
 */
async function resolveRepoFile(repo: string, raw: unknown): Promise<{ rel: string; abs: string }> {
  if (typeof raw !== 'string' || raw === '' || raw.includes('\0')) throw new GitError('path required');
  if (path.isAbsolute(raw)) throw new GitError('path must be relative to the repo');
  const norm = path.posix.normalize(raw.replace(/\\/g, '/'));
  if (norm === '.' || norm === '..' || norm.startsWith('../') || norm.startsWith('/')) {
    throw new GitError('path escapes the repo');
  }
  const rel = norm.replace(/\/+$/, '');
  const abs = path.join(repo, ...rel.split('/'));
  if (!within(abs, repo) || abs === repo) throw new GitError('path escapes the repo');
  // a deleted file may have taken its directories with it: check the nearest
  // ancestor that still exists (the missing part below it cannot be a symlink)
  let anchor = path.dirname(abs);
  while (anchor !== repo && !(await fs.lstat(anchor).catch(() => null))) anchor = path.dirname(anchor);
  let real: string;
  try {
    real = await safePath(anchor);
  } catch (e: unknown) {
    throw new GitError(errMessage(e));
  }
  if (!within(real, repo)) throw new GitError('path escapes the repo');
  // the jail above covers the folder; the file itself must not be one of the secret/state
  // files either — by the name asked for, or by what a link at that name points to
  const target = await fs.realpath(abs).catch(() => null);
  if (denied(abs) || denied(path.join(real, path.basename(abs))) || (target !== null && denied(target))) {
    throw new GitError(`refusing to touch ${rel}`, 403);
  }
  return { rel, abs };
}

// ---------------------------------------------------------------------------
// status --porcelain=v2 -z
// ---------------------------------------------------------------------------

/** One change, as the review screen lists it. A file with both staged and
 *  unstaged edits appears twice (once per side), like `git status` does. */
export interface GitFileChange {
  /** repo-relative, forward slashes */
  path: string;
  /** M modified · T type change · A added · D deleted · R renamed · C copied · U conflict · ? untracked */
  status: string;
  staged: boolean;
  /** rename/copy source */
  oldPath?: string;
}

export interface ParsedStatus {
  branch: string | null;
  /** short commit id, null before the first commit */
  oid: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  files: GitFileChange[];
  /** distinct paths with any change */
  changed: number;
}

/** Index of the end of the `n`th space-separated field (the space after it). */
function nthSpace(s: string, n: number): number {
  let i = -1;
  for (let k = 0; k < n; k++) {
    i = s.indexOf(' ', i + 1);
    if (i < 0) return -1;
  }
  return i;
}

/**
 * Parse `git status --porcelain=v2 --branch -z`. Records are NUL-terminated;
 * a rename/copy record (`2 …`) is followed by one extra NUL-terminated field,
 * its original path. Paths may contain spaces, so the fixed fields are counted
 * off the front and the rest of the record is the path.
 */
export function parsePorcelainV2(raw: string): ParsedStatus {
  const out: ParsedStatus = { branch: null, oid: null, upstream: null, ahead: null, behind: null, files: [], changed: 0 };
  const recs = raw.split('\0');
  const paths = new Set<string>();
  const push = (path: string, status: string, staged: boolean, oldPath?: string): void => {
    out.files.push(oldPath === undefined ? { path, status, staged } : { path, status, staged, oldPath });
    paths.add(path);
  };
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i];
    if (!rec) continue;
    const kind = rec[0];
    if (kind === '#') {
      const m = rec.match(/^# branch\.(\w+) (.*)$/);
      if (!m) continue;
      const [, key, val] = m;
      if (key === 'oid') out.oid = val === '(initial)' ? null : val.slice(0, 9);
      else if (key === 'head') out.branch = val === '(detached)' ? null : val;
      else if (key === 'upstream') out.upstream = val;
      else if (key === 'ab') {
        const ab = val.match(/^\+(\d+) -(\d+)$/);
        if (ab) {
          out.ahead = Number(ab[1]);
          out.behind = Number(ab[2]);
        }
      }
    } else if (kind === '1' || kind === '2') {
      // 1 XY sub mH mI mW hH hI <path>
      // 2 XY sub mH mI mW hH hI Xscore <path>\0<origPath>
      const fixed = kind === '1' ? 8 : 9;
      const cut = nthSpace(rec, fixed);
      if (cut < 0) continue;
      const file = rec.slice(cut + 1);
      const xy = rec.slice(2, 4);
      let orig: string | undefined;
      if (kind === '2') {
        orig = recs[i + 1];
        i += 1;
      }
      const [x, y] = [xy[0], xy[1]];
      if (x && x !== '.') push(file, x, true, (x === 'R' || x === 'C') && orig ? orig : undefined);
      if (y && y !== '.') push(file, y, false, (y === 'R' || y === 'C') && orig ? orig : undefined);
    } else if (kind === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 <path>
      const cut = nthSpace(rec, 10);
      if (cut < 0) continue;
      push(rec.slice(cut + 1), 'U', false);
    } else if (kind === '?') {
      push(rec.slice(2), '?', false);
    }
    // '!' (ignored) is never requested
  }
  out.changed = paths.size;
  return out;
}

async function statusOf(repo: string): Promise<ParsedStatus> {
  const run = await runGit(repo, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], {
    timeoutMs: STATUS_TIMEOUT_MS,
    maxBuffer: STATUS_MAX_BUFFER,
  });
  if (run.overflow) throw new GitError('too many changed files to list');
  return parsePorcelainV2(run.stdout.toString('utf8'));
}

// ---------------------------------------------------------------------------
// repo discovery
// ---------------------------------------------------------------------------

export interface RepoSummary {
  root: string;
  /** relative to the scanned folder (`.` when the folder is the repo) */
  name: string;
  /** branch name, or `detached at <sha>` */
  branch: string;
  changed: number;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** status could not be read (ownership, corruption, timeout) */
  error?: string;
}

export interface RepoList {
  dir: string;
  /** true when `dir` sits inside a work tree, so `repos` is that one repo */
  insideRepo: boolean;
  repos: RepoSummary[];
  /** repos found, including the clean ones `all=0` leaves out */
  scanned: number;
  /** clean repos left out of `repos` */
  hiddenClean: number;
  /** the scan stopped at its directory/repo cap */
  capped: boolean;
}

async function isRepoRoot(dir: string): Promise<boolean> {
  // `.git` is a directory for a normal clone, a file for worktrees and submodules
  const st = await fs.lstat(path.join(dir, '.git')).catch(() => null);
  return !!st && (st.isDirectory() || st.isFile());
}

async function subdirs(dir: string): Promise<string[]> {
  const ents = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return ents
    .filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * Repo roots directly under `dir` (depth 1) and one level further down for
 * plain folders (depth 2: `clients/acme-api`). Only `.git` existence is checked
 * here — no git process per directory — so the scan is cheap.
 */
async function findChildRepos(dir: string): Promise<{ roots: string[]; capped: boolean }> {
  const seen = new Set<string>();
  const roots: string[] = [];
  let budget = REPO_SCAN_MAX_DIRS;
  let capped = false;
  const consider = async (candidate: string): Promise<'repo' | 'dir' | null> => {
    if (budget-- <= 0) {
      capped = true;
      return null;
    }
    let real: string;
    try {
      real = await safePath(candidate);
    } catch {
      return null;
    }
    const st = await fs.stat(real).catch(() => null);
    if (!st?.isDirectory() || seen.has(real)) return null;
    seen.add(real);
    if (await isRepoRoot(real)) {
      if (roots.length >= REPO_SCAN_MAX_REPOS) {
        capped = true;
        return null;
      }
      roots.push(real);
      return 'repo';
    }
    return 'dir';
  };
  const plain: string[] = [];
  for (const name of await subdirs(dir)) {
    const p = path.join(dir, name);
    if ((await consider(p)) === 'dir') plain.push(p);
  }
  for (const parent of plain) {
    if (capped) break;
    for (const name of await subdirs(parent)) await consider(path.join(parent, name));
  }
  return { roots, capped };
}

function describeBranch(s: ParsedStatus): string {
  if (s.branch) return s.branch;
  return s.oid ? `detached at ${s.oid}` : 'no commits yet';
}

async function summarise(root: string, base: string): Promise<RepoSummary> {
  const name = path.relative(base, root) || path.basename(root) || '.';
  try {
    const s = await statusOf(root);
    const out: RepoSummary = { root, name, branch: describeBranch(s), changed: s.changed };
    if (s.upstream) {
      out.upstream = s.upstream;
      if (s.ahead !== null) out.ahead = s.ahead;
      if (s.behind !== null) out.behind = s.behind;
    }
    return out;
  } catch (e: unknown) {
    return { root, name, branch: '', changed: 0, error: errMessage(e) };
  }
}

export async function listRepos(rawDir: string, all: boolean): Promise<RepoList> {
  let dir: string;
  try {
    dir = await safePath(rawDir);
  } catch (e: unknown) {
    throw new GitError(errMessage(e));
  }
  const st = await fs.stat(dir).catch(() => null);
  if (!st?.isDirectory()) throw new GitError('not a directory');

  const top = await toplevelOf(dir);
  let roots: string[];
  let capped = false;
  let base = dir;
  if (top) {
    roots = [top];
    base = path.dirname(top);
  } else {
    ({ roots, capped } = await findChildRepos(dir));
  }

  const summaries = await mapLimit(roots, REPO_STATUS_CONCURRENCY, (r) => summarise(r, base));
  // a repo that could not be read is always listed, so its error is visible
  const repos = all ? summaries : summaries.filter((r) => r.changed > 0 || r.error);
  return {
    dir,
    insideRepo: !!top,
    repos,
    scanned: summaries.length,
    hiddenClean: summaries.length - repos.length,
    capped,
  };
}

// ---------------------------------------------------------------------------
// diff
// ---------------------------------------------------------------------------

export interface FileDiff {
  repo: string;
  path: string;
  staged: boolean;
  untracked: boolean;
  /** unified diff text (-U3), '' when binary or too large */
  diff: string;
  binary: boolean;
  /** the diff was cut at DIFF_MAX_BYTES (or the file was too large to read) */
  truncated: boolean;
}

const BINARY_RE = /^(Binary files .* differ|GIT binary patch)$/m;
const DIFF_FLAGS = ['--no-color', '--no-ext-diff', '--no-textconv', '-U3', '--src-prefix=a/', '--dst-prefix=b/'];

/** Cut a buffer that overflowed at the last whole line, decoded as UTF-8. */
function cutAtLine(buf: Buffer): string {
  const nl = buf.lastIndexOf(0x0a);
  return buf.subarray(0, nl >= 0 ? nl + 1 : buf.length).toString('utf8');
}

export async function fileDiff(rawRepo: unknown, rawPath: unknown, staged: boolean): Promise<FileDiff> {
  const repo = await resolveRepo(rawRepo);
  const { rel, abs } = await resolveRepoFile(repo, rawPath);
  // full status, not one limited to `rel`: a rename only pairs up when git sees both paths
  const status = await statusOf(repo);
  const entry =
    status.files.find((f) => f.path === rel && f.staged === staged) ??
    status.files.find((f) => f.path === rel);
  const untracked = entry?.status === '?' && !staged;
  const base: FileDiff = { repo, path: rel, staged, untracked, diff: '', binary: false, truncated: false };

  let run: GitRun;
  if (untracked) {
    const st = await fs.lstat(abs).catch(() => null);
    if (!st) throw new GitError('file not found', 404);
    if (st.isFile() && st.size > UNTRACKED_DIFF_MAX_FILE) return { ...base, truncated: true };
    // no-index exits 1 when the two sides differ — that is the normal case here
    run = await runGit(repo, ['diff', '--no-index', ...DIFF_FLAGS, '--', '/dev/null', rel], {
      timeoutMs: DIFF_TIMEOUT_MS,
      maxBuffer: DIFF_MAX_BYTES,
      okCodes: [0, 1],
    });
  } else {
    // a staged rename only diffs as a rename when both of its paths are in the pathspec
    const spec = entry?.oldPath ? [rel, entry.oldPath] : [rel];
    run = await runGit(repo, ['diff', ...(staged ? ['--cached', '-M'] : []), ...DIFF_FLAGS, '--', ...spec], {
      timeoutMs: DIFF_TIMEOUT_MS,
      maxBuffer: DIFF_MAX_BYTES,
    });
  }

  // binary check on the raw bytes: a header line, or a NUL in what came back
  const head = run.stdout.subarray(0, 64 * 1024);
  if (BINARY_RE.test(head.toString('utf8')) || head.includes(0)) return { ...base, binary: true };
  if (run.overflow) return { ...base, diff: cutAtLine(run.stdout), truncated: true };
  return { ...base, diff: run.stdout.toString('utf8') };
}

// ---------------------------------------------------------------------------
// discard
// ---------------------------------------------------------------------------

export interface DiscardResult {
  ok: true;
  repo: string;
  path: string;
  /** 'deleted' for an untracked file, 'restored' for a tracked one */
  action: 'deleted' | 'restored';
}

async function hasHead(repo: string): Promise<boolean> {
  const run = await runGit(repo, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], { okCodes: [0, 1, 128] });
  return run.code === 0;
}

/**
 * Throw away every change to one file: an untracked file is deleted (only if
 * git really reports it untracked — never an ignored or tracked one); a tracked
 * file's index and work-tree copies go back to HEAD. A staged rename takes its
 * source path with it, so the old file comes back and the new one goes.
 */
export async function discardFile(rawRepo: unknown, rawPath: unknown): Promise<DiscardResult> {
  const repo = await resolveRepo(rawRepo);
  const { rel, abs } = await resolveRepoFile(repo, rawPath);
  const status = await statusOf(repo);
  const entries = status.files.filter((f) => f.path === rel || f.oldPath === rel);
  if (entries.length === 0) throw new GitError('no changes to discard for this file', 409);

  if (entries.every((f) => f.status === '?')) {
    const st = await fs.lstat(abs).catch(() => null);
    if (!st) throw new GitError('file not found', 404);
    if (!st.isFile() && !st.isSymbolicLink()) throw new GitError('refusing to delete a directory');
    // a symlink is removed itself; its target is never touched
    await fs.unlink(abs);
    return { ok: true, repo, path: rel, action: 'deleted' };
  }

  if (!(await hasHead(repo))) throw new GitError('this repo has no commits yet, so there is nothing to restore to');
  const spec = new Set<string>([rel]);
  for (const f of entries) {
    spec.add(f.path);
    if (f.oldPath) spec.add(f.oldPath);
  }
  // every path in the pathspec must be jailed too (a rename source came from git, not the client)
  for (const p of spec) await resolveRepoFile(repo, p);
  await runGit(repo, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...spec], {
    timeoutMs: DIFF_TIMEOUT_MS,
  });
  return { ok: true, repo, path: rel, action: 'restored' };
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------

function sendError(reply: { code(n: number): { send(b: unknown): unknown } }, e: unknown): unknown {
  const status = e instanceof GitError ? e.status : 400;
  return reply.code(status).send({ error: errMessage(e) });
}

export function registerGitRoutes(app: FastifyInstance): void {
  /** The repos to review for a folder: the enclosing repo, or the repos inside it. */
  app.get('/api/git/repos', async (req, reply) => {
    const { dir, all } = req.query as { dir?: string; all?: string };
    if (typeof dir !== 'string' || dir.trim() === '') return reply.code(400).send({ error: 'dir required' });
    try {
      return await listRepos(dir, all === '1' || all === 'true');
    } catch (e: unknown) {
      return sendError(reply, e);
    }
  });

  /** Changed files of one repo. */
  app.get('/api/git/status', async (req, reply) => {
    const { repo } = req.query as { repo?: string };
    try {
      const root = await resolveRepo(repo);
      return (await statusOf(root)).files;
    } catch (e: unknown) {
      return sendError(reply, e);
    }
  });

  /** Unified diff of one file, staged or unstaged side. */
  app.get('/api/git/diff', async (req, reply) => {
    const { repo, path: file, staged } = req.query as { repo?: string; path?: string; staged?: string };
    try {
      return await fileDiff(repo, file, staged === '1' || staged === 'true');
    } catch (e: unknown) {
      return sendError(reply, e);
    }
  });

  /** Revert one file to HEAD (tracked) or delete it (untracked). Cannot be undone. */
  app.post('/api/git/discard', async (req, reply) => {
    const body = (req.body ?? {}) as { repo?: unknown; path?: unknown };
    try {
      return await discardFile(body.repo, body.path);
    } catch (e: unknown) {
      return sendError(reply, e);
    }
  });
}
