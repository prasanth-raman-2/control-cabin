import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { config } from '../config.js';
import { buildVsix } from './vsix.js';
import { forgetWindows, startBridge, type Selection } from './bridge.js';

const execFileP = promisify(execFile);
const DATA = config.vscode.dataDir;
const TOKEN_FILE = path.join(DATA, 'token');
const PID_FILE = path.join(DATA, 'serve.pid');
export const BRIDGE_DIR = path.join(DATA, 'bridge');
/** repo/vscode-ext/claude-console-bridge, from server/dist/vscode/ */
const EXT_SRC = fileURLToPath(new URL('../../../vscode-ext/claude-console-bridge/', import.meta.url));

/**
 * The clean layout: explorer on the left, editor on the right, nothing else — the chat
 * lives in the console. Written to the server's Machine settings only where unset, so a
 * change made inside VS Code wins. (Workspace trust and the startup editor are browser-
 * profile settings that Machine scope cannot set; the bridge extension sets those once.)
 */
const LAYOUT: Record<string, unknown> = {
  'workbench.activityBar.location': 'hidden',
  'workbench.secondarySideBar.defaultVisibility': 'hidden',
  'chat.disableAIFeatures': true,
  'chat.commandCenter.enabled': false,
  'window.commandCenter': false,
  'workbench.layoutControl.enabled': false,
  'workbench.tips.enabled': false,
  'editor.minimap.enabled': false,
  'explorer.openEditors.visible': 0,
  'extensions.ignoreRecommendations': true,
  'telemetry.telemetryLevel': 'off',
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

/** GET /_vscode/ with the token: 200/302 = up; 202 = still downloading the server; refused = starting. */
function probe(port: number, token: string): Promise<number> {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/_vscode/', headers: { cookie: `vscode-tkn=${token}` } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => resolve(0));
    req.setTimeout(5000, () => req.destroy());
  });
}

class VSCodeManager {
  private child: ChildProcess | null = null;
  private starting: Promise<void> | null = null;
  port = 0;
  token = '';
  private lastActive = Date.now();
  private liveSockets = 0;
  private idleTimer: ReturnType<typeof setInterval> | null = null;
  private onSelection: (s: Selection) => void = () => {};
  /** what the last failed start said — the Code tab shows it */
  lastError: string | null = null;
  phase: 'stopped' | 'starting' | 'downloading' | 'ready' = 'stopped';

  get available(): boolean {
    return config.vscode.enabled && !!config.vscode.codeBin;
  }

  setSelectionHandler(fn: (s: Selection) => void): void {
    this.onSelection = fn;
  }

  /** Mark use: a proxied request or an open VS Code connection keeps it from idling out. */
  touch(): void {
    this.lastActive = Date.now();
  }
  socketOpened(): void {
    this.liveSockets += 1;
    this.touch();
  }
  socketClosed(): void {
    this.liveSockets = Math.max(0, this.liveSockets - 1);
    this.touch();
  }

  /** Start it if needed and wait until it answers. Concurrent callers share one start. */
  async ensureRunning(): Promise<void> {
    if (!this.available) throw new Error('VS Code (the `code` command) was not found on this machine');
    if (this.child && this.phase === 'ready') return;
    if (!this.starting) {
      this.starting = this.start().catch((e) => {
        this.lastError = String(e?.message ?? e);
        this.stop();
        throw e;
      });
      this.starting.finally(() => (this.starting = null)).catch(() => {});
    }
    await this.starting;
  }

  private async start(): Promise<void> {
    this.lastError = null;
    this.phase = 'starting';
    await fs.mkdir(DATA, { recursive: true, mode: 0o700 });
    await fs.chmod(DATA, 0o700);
    await this.killStale();
    await startBridge(BRIDGE_DIR, (s) => this.onSelection(s));
    // ONE token for good, not one per start: VS Code hands it to the browser as its
    // `vscode-tkn` cookie (7 days) and the editor authenticates its connection with that
    // copy — a fresh token per restart left every open browser with a dead one ("auth mismatch").
    const saved = (await fs.readFile(TOKEN_FILE, 'utf8').catch(() => '')).trim();
    this.token = /^[\w-]{24,}$/.test(saved) ? saved : randomBytes(24).toString('base64url');
    if (this.token !== saved) await fs.writeFile(TOKEN_FILE, this.token, { mode: 0o600 });
    await this.presetLayout();
    this.port = await freePort();
    const child = spawn(
      config.vscode.codeBin!,
      [
        'serve-web',
        '--host', '127.0.0.1',
        '--port', String(this.port),
        '--connection-token-file', TOKEN_FILE,
        '--server-base-path', '/_vscode',
        '--server-data-dir', DATA,
        '--disable-telemetry',
        // serve-web asks interactively otherwise; enabling the Code tab ([vscode] enabled)
        // is the operator's acceptance of the VS Code Server licence terms
        '--accept-server-license-terms',
      ],
      // its own process group, so stopping it takes the server it spawns along too
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CONSOLE_BRIDGE: BRIDGE_DIR } },
    );
    this.child = child;
    let tail = '';
    const log = (d: Buffer) => {
      const text = d.toString().replace(/tkn=[\w-]+/g, 'tkn=…'); // never log the token
      tail = (tail + text).slice(-2000);
      if (/Downloading server/i.test(text)) this.phase = 'downloading';
    };
    child.stdout?.on('data', log);
    child.stderr?.on('data', log);
    child.on('exit', (code) => {
      if (this.child === child) {
        this.child = null;
        this.phase = 'stopped';
        forgetWindows();
        if (code) this.lastError = `VS Code exited (${code}): ${tail.slice(-300)}`;
      }
    });
    await fs.writeFile(PID_FILE, String(child.pid ?? ''), { mode: 0o600 });

    // first run downloads the server (~600 MB): allow ten minutes
    const deadline = Date.now() + 600_000;
    for (;;) {
      if (!this.child) throw new Error(this.lastError ?? 'VS Code stopped while starting');
      const status = await probe(this.port, this.token);
      if (status === 200 || status === 302) break;
      if (status === 202) this.phase = 'downloading';
      if (Date.now() > deadline) throw new Error('VS Code did not start within 10 minutes');
      await new Promise((r) => setTimeout(r, 1000));
    }
    await this.installBridgeExtension().catch((e) => console.error('[vscode] bridge extension not installed:', e?.message ?? e));
    this.phase = 'ready';
    this.touch();
    this.idleTimer ??= setInterval(() => this.idleCheck(), 60_000);
  }

  private idleCheck(): void {
    const idle = config.vscode.idleMinutes;
    if (!idle || !this.child || this.liveSockets > 0) return;
    if (Date.now() - this.lastActive > idle * 60_000) {
      console.log(`[vscode] idle for ${idle} min — stopping`);
      this.stop();
    }
  }

  stop(): void {
    const child = this.child;
    this.child = null;
    this.phase = 'stopped';
    forgetWindows();
    if (child?.pid) {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        try {
          child.kill('SIGTERM');
        } catch {}
      }
    }
  }

  /** A serve-web left by a previous console run (crash, kill -9) holds the data dir — end it. */
  private async killStale(): Promise<void> {
    const pid = Number(await fs.readFile(PID_FILE, 'utf8').catch(() => ''));
    if (!pid || pid === this.child?.pid) return;
    try {
      const { stdout } = await execFileP('ps', ['-o', 'command=', '-p', String(pid)]);
      if (/serve-web/.test(stdout)) process.kill(-pid, 'SIGTERM');
    } catch {
      /* not running */
    }
  }

  private async presetLayout(): Promise<void> {
    const file = path.join(DATA, 'data', 'Machine', 'settings.json');
    let current: Record<string, unknown> = {};
    try {
      current = JSON.parse(await fs.readFile(file, 'utf8'));
    } catch {
      /* none yet, or hand-edited into invalid JSON — then leave it alone */
      if (existsSync(file)) return;
    }
    const next = { ...LAYOUT, ...current };
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(next, null, 2) + '\n');
  }

  /** Install the companion extension with the server's own CLI, once per version. */
  private async installBridgeExtension(): Promise<void> {
    const pkg = JSON.parse(await fs.readFile(path.join(EXT_SRC, 'package.json'), 'utf8')) as { name: string; publisher: string; version: string };
    const installed = path.join(DATA, 'extensions', `${pkg.publisher}.${pkg.name}-${pkg.version}`);
    if (existsSync(installed)) return;
    const root = path.join(homedir(), '.vscode', 'cli', 'serve-web');
    // only real server builds (the folder also holds lru.json and .locks), newest first
    const builds = (await fs.readdir(root).catch(() => [] as string[])).filter((b) => existsSync(path.join(root, b, 'bin', 'code-server')));
    const stats = await Promise.all(builds.map(async (b) => ({ b, t: (await fs.stat(path.join(root, b)).catch(() => null))?.mtimeMs ?? 0 })));
    const newest = stats.sort((x, y) => y.t - x.t)[0]?.b;
    if (!newest) throw new Error('the VS Code server CLI was not found');
    const cli = path.join(root, newest, 'bin', 'code-server');
    const vsix = path.join(DATA, `${pkg.name}-${pkg.version}.vsix`);
    await buildVsix(EXT_SRC, vsix);
    await execFileP(cli, ['--install-extension', vsix, '--force', '--server-data-dir', DATA, '--extensions-dir', path.join(DATA, 'extensions')], {
      timeout: 120_000,
    });
    console.log(`[vscode] installed ${pkg.publisher}.${pkg.name} ${pkg.version}`);
  }
}

export const vscode = new VSCodeManager();
