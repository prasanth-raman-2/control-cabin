import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseIni, iniValue, type IniData } from './ini.js';

const CONF_DIR = path.join(homedir(), '.config', 'claude-console');
const ENV_FILE = path.join(CONF_DIR, 'env');

// ---------------------------------------------------------------------------
// Secrets: KEY=value pairs from the chmod-600 env file → process.env (no overwrite).
// Settings live in config.ini; secrets (APP_PASSWORD_HASH, API keys) only live here.
// ---------------------------------------------------------------------------
if (existsSync(ENV_FILE)) {
  for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}

// ---------------------------------------------------------------------------
// Settings: config.default.ini (committed) overlaid by config.ini (gitignored),
// then overlaid by the legacy environment variables so older deployments that
// only have ~/.config/claude-console/env keep working unchanged.
// ---------------------------------------------------------------------------

// This file runs as server/dist/config.js, so the repo root is two levels up.
const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

function loadIni(file: string): IniData {
  try {
    return parseIni(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

// Order matters: config.ini wins over config.default.ini.
const iniFiles: IniData[] = [loadIni(path.join(REPO_ROOT, 'config.ini')), loadIni(path.join(REPO_ROOT, 'config.default.ini'))];

/** env var (if set and non-empty) → config.ini → config.default.ini → fallback. */
function setting(envKey: string | null, section: string, key: string, fallback: string): string {
  if (envKey !== null) {
    const fromEnv = process.env[envKey];
    if (fromEnv !== undefined && fromEnv.trim() !== '') return fromEnv.trim();
  }
  const fromIni = iniValue(iniFiles, section, key);
  return fromIni !== '' ? fromIni : fallback;
}

/** Allow `~/foo` and relative paths in the ini; absolute paths pass through. */
function resolvePath(value: string): string {
  if (value.startsWith('~/')) return path.join(homedir(), value.slice(2));
  if (value === '~') return homedir();
  return path.resolve(value);
}

/** Bare command names (no slash) stay bare so PATH resolves them at spawn time. */
function resolveBin(value: string): string {
  return value.includes('/') ? resolvePath(value) : value;
}

/** Split a `a, b:c` ini list into trimmed, non-empty parts. */
function list(value: string): string[] {
  return value.split(/[,:]/).map((s) => s.trim()).filter(Boolean);
}

/**
 * `none` turns a setting off. Blanking a key in config.ini cannot do that — an empty
 * value falls through to config.default.ini, which is exactly where the non-empty
 * default lives — so every opt-out-able setting takes this sentinel instead.
 */
function noneable(value: string): string {
  return value.trim().toLowerCase() === 'none' ? '' : value.trim();
}

/** The effort levels the installed `claude` accepts (`--effort`). */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

function effortOrNone(value: string): EffortLevel | '' {
  const v = noneable(value).toLowerCase();
  return (EFFORT_LEVELS as readonly string[]).includes(v) ? (v as EffortLevel) : '';
}

const localClaude = path.join(homedir(), '.local', 'bin', 'claude');
const port = Number(setting('CONSOLE_PORT', 'server', 'port', '8877'));
const home = homedir();

// Roots the file APIs may serve. $HOME always, plus the extra roots from the ini —
// /tmp by default, because that is where Claude writes the scratch files it then
// asks you to look at (generated HTML, artifacts, one-off scripts). Roots that do
// not exist, or that already live under $HOME, are dropped as redundant/noise.
const extraFileRoots = list(noneable(setting('CONSOLE_EXTRA_FILE_ROOTS', 'paths', 'extra_file_roots', '/tmp')))
  .map(resolvePath)
  .filter((p) => p !== '/' && p !== home && !p.startsWith(home + path.sep) && existsSync(p));
const fileRoots = [home, ...new Set(extraFileRoots)];

// Folders work mode hides (chats, projects, search hits under them). Kept as written —
// /tmp is a symlink to /private/tmp on macOS, so the default lists both spellings.
const privateFolders = [
  ...new Set(
    noneable(setting(null, 'privacy', 'private_folders', '/tmp, /private/tmp'))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map(resolvePath)
      .filter((p) => p !== '/' && p !== home),
  ),
];

/**
 * MCP servers `/api/ai` may attach, as `name=url` pairs.
 *
 * Names only ever come from here — a request asks for `mcp: ["notes"]` and never supplies a URL or a
 * command. That is the whole security argument: anyone holding the session cookie can reach the
 * servers this machine's owner configured and nothing else. A request-supplied `stdio` server would
 * be `command: "bash"`, i.e. remote code execution, so only `http(s)` URLs are accepted here too.
 *
 * Split on commas alone, not `list()`: a URL contains colons.
 */
const mcpServers: Record<string, string> = Object.fromEntries(
  setting('CONSOLE_MCP_SERVERS', 'mcp', 'servers', '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf('=');
      return at === -1 ? ['', ''] : [entry.slice(0, at).trim(), entry.slice(at + 1).trim()];
    })
    .filter(([name, url]) => /^[a-z0-9_-]+$/i.test(name) && /^https?:\/\//.test(url)),
);

// VS Code (the Code tab): `code serve-web`, found in the usual install places unless set.
const codeCandidates = [
  '/usr/local/bin/code',
  '/opt/homebrew/bin/code',
  path.join(homedir(), '.local', 'bin', 'code'),
  '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
  '/usr/bin/code',
  '/snap/bin/code',
];
const vscodeBinSetting = setting(null, 'vscode', 'code_bin', '');

export const config = {
  confDir: CONF_DIR,
  envFile: ENV_FILE,
  host: setting('CONSOLE_HOST', 'server', 'host', '127.0.0.1'),
  port: Number.isFinite(port) && port > 0 ? port : 8877,
  /** `[server] localhost`: also listen on 127.0.0.1 (a secure context for VS Code) */
  alsoLocalhost: setting(null, 'server', 'localhost', 'false').toLowerCase() === 'true',
  /** On a restart, how long to let a chat that is mid-answer finish. Keep below the unit's TimeoutStopSec. */
  drainSeconds: Math.min(600, Math.max(0, parseInt(setting(null, 'server', 'drain_seconds', '120'), 10) || 0)),
  passwordHash: process.env.APP_PASSWORD_HASH ?? '',
  claudeDir: path.join(homedir(), '.claude'),
  claudeJson: path.join(homedir(), '.claude.json'),
  // default: ~/.local/bin/claude when it exists, otherwise plain `claude` off PATH
  claudeBin: resolveBin(setting('CLAUDE_BIN', 'paths', 'claude_bin', existsSync(localClaude) ? localClaude : 'claude')),
  uploadsDir: resolvePath(setting(null, 'paths', 'uploads_dir', path.join(homedir(), 'claude-uploads'))),
  // The Agent SDK vendors its own pinned Claude Code CLI, which lags the one you
  // install and update yourself — so its model list and slash commands drift out of
  // step with `claude` in the Terminal. Chats drive claudeBin instead unless this is
  // turned off (the escape hatch if a CLI release ever breaks the SDK protocol).
  chatUseNativeCli: setting('CHAT_USE_NATIVE_CLI', 'chat', 'use_native_cli', 'true').toLowerCase() !== 'false',
  home,
  /** Every root the file panel / file API may read from ($HOME first). */
  fileRoots,
  /** `[privacy] private_folders`: what work mode hides. */
  privateFolders,
  /** `[vscode]`: the Code tab (VS Code's own serve-web behind the console). */
  vscode: {
    enabled: setting(null, 'vscode', 'enabled', 'false').toLowerCase() === 'true',
    /** null = not installed anywhere we looked (the tab then says how to get it) */
    codeBin: vscodeBinSetting ? resolvePath(vscodeBinSetting) : codeCandidates.find((p) => existsSync(p)) ?? null,
    idleMinutes: Math.max(0, parseInt(setting(null, 'vscode', 'idle_minutes', '120'), 10) || 0),
    dataDir: path.join(CONF_DIR, 'vscode'),
  },
  // Defaults for a brand-new chat. Empty string = "leave it to the CLI's own
  // settings" (~/.claude/settings.json), so an operator can opt out of each one.
  calendar: {
    /** Comma-separated ICS feeds. A secret Google address is a credential, so
     *  it belongs in the env file, not config.ini. */
    icsUrls: setting('CALENDAR_ICS_URLS', 'calendar', 'ics_urls', '')
      .split(',')
      .map((u) => u.trim())
      .filter((u) => /^https?:\/\//.test(u)),
    refreshMinutes: Math.max(5, parseInt(setting('CALENDAR_REFRESH_MINUTES', 'calendar', 'refresh_minutes', '30'), 10) || 30),
    /** How far back and forward to keep expanded occurrences. */
    pastDays: Math.max(1, parseInt(setting('CALENDAR_PAST_DAYS', 'calendar', 'past_days', '7'), 10) || 7),
    futureDays: Math.max(7, parseInt(setting('CALENDAR_FUTURE_DAYS', 'calendar', 'future_days', '120'), 10) || 120),
  },
  briefing: {
    /** Server-local hour the morning briefing is generated. */
    hour: Math.min(23, Math.max(0, parseInt(setting('BRIEFING_HOUR', 'briefing', 'hour', '6'), 10) || 6)),
    /** What it tracks — free text handed to the model, one clause per line. */
    topics: setting(
      'BRIEFING_TOPICS',
      'briefing',
      'topics',
      'AI and developer tools; open source; general technology; science; significant world news',
    ),
    timezone: setting('BRIEFING_TZ', 'briefing', 'timezone', ''),
    /** Who this is for and what they are working toward — the coach needs to know. */
    about: setting('BRIEFING_ABOUT', 'briefing', 'about', ''),
    goals: setting('BRIEFING_GOALS', 'briefing', 'goals', ''),
  },
  news: {
    /** Server-local hour the news collector runs. */
    hour: Math.min(23, Math.max(0, parseInt(setting('NEWS_HOUR', 'news', 'hour', '4'), 10) || 4)),
    /** One markdown file per day lands here. */
    dir: resolvePath(setting('NEWS_DIR', 'news', 'dir', path.join(homedir(), 'news'))),
  },
  chatDefaults: {
    model: noneable(setting('CHAT_DEFAULT_MODEL', 'chat', 'default_model', 'claude-opus-5-5')),
    permissionMode: noneable(setting('CHAT_DEFAULT_PERMISSION_MODE', 'chat', 'default_permission_mode', 'bypassPermissions')),
    effort: effortOrNone(setting('CHAT_DEFAULT_EFFORT', 'chat', 'default_effort', 'high')),
  },
  /** Answer a chat through the Anthropic API when Claude Code cannot — see chat/fallback.ts.
   *  The key itself is a secret: CONSOLE_FALLBACK_API_KEY in the env file, never here. */
  fallback: {
    enabled: setting(null, 'fallback', 'enabled', 'true').toLowerCase() !== 'false',
    /** the venv server/fallback/install.sh builds (outside the repo: rsync --delete) */
    python: resolvePath(
      setting(null, 'fallback', 'python', path.join(homedir(), '.local/share/claude-console/fallback-venv/bin/python')),
    ),
    /** '' = the chat's own model; `chat` in the ini says the same thing explicitly */
    model: ((m) => (m === 'chat' ? '' : m))(setting(null, 'fallback', 'model', 'chat')),
    maxTokens: Math.min(128_000, Math.max(1024, parseInt(setting(null, 'fallback', 'max_tokens', '64000'), 10) || 64_000)),
    /** characters of conversation resent per turn; the oldest turns go first */
    historyChars: Math.max(10_000, parseInt(setting(null, 'fallback', 'history_chars', '300000'), 10) || 300_000),
  },
  /** Monthly housekeeping — see maintenance.ts. Server-local day/hour. */
  maintenance: {
    enabled: setting(null, 'maintenance', 'enabled', 'true').toLowerCase() !== 'false',
    day: Math.min(28, Math.max(1, parseInt(setting(null, 'maintenance', 'day', '1'), 10) || 1)),
    hour: Math.min(23, Math.max(0, parseInt(setting(null, 'maintenance', 'hour', '3'), 10) || 3)),
    /** where anything leaving the state folder goes, one subfolder per month */
    archiveDir: resolvePath(setting(null, 'maintenance', 'archive_dir', path.join(homedir(), 'claude-console-archive'))),
  },
  webDist: resolvePath(setting('WEB_DIST', 'paths', 'web_dist', path.join(REPO_ROOT, 'web', 'dist'))),
  sessionsFile: path.join(CONF_DIR, 'web-sessions.json'),
  /** name -> URL of every MCP server `/api/ai` is allowed to attach. */
  mcpServers,
  novncUrl: setting('NOVNC_URL', 'vnc', 'novnc_url', ''),
  desktopNovncUrl: setting('DESKTOP_NOVNC_URL', 'vnc', 'desktop_novnc_url', ''),
};
