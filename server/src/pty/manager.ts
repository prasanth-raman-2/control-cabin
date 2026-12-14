import pty from 'node-pty';
import { execFileSync } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { config } from '../config.js';
import * as locks from '../lib/locks.js';

type Emit = (msg: Record<string, unknown>) => void;

/**
 * On macOS node-pty starts every PTY through a small `spawn-helper` binary, and npm can
 * unpack it without its execute bit — then EVERY terminal (shell and claude alike) fails
 * with "posix_spawnp failed". Restore the bit once at startup. Linux does not use it.
 */
function ensureSpawnHelper(): void {
  if (process.platform !== 'darwin') return;
  try {
    const root = path.dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
    for (const dir of [path.join(root, 'prebuilds', `darwin-${process.arch}`), path.join(root, 'build', 'Release')]) {
      const helper = path.join(dir, 'spawn-helper');
      if (!existsSync(helper)) continue;
      try {
        accessSync(helper, constants.X_OK);
      } catch {
        chmodSync(helper, statSync(helper).mode | 0o111);
        console.error(`[pty] made ${helper} executable`);
      }
    }
  } catch (e) {
    console.error('[pty] could not check node-pty spawn-helper:', e);
  }
}
ensureSpawnHelper();

/** tmux wherever this machine keeps it (distro, Homebrew on Apple silicon or Intel); null = not installed. */
function tmuxBin(): string | null {
  return ['/usr/bin/tmux', '/opt/homebrew/bin/tmux', '/usr/local/bin/tmux'].find((p) => existsSync(p)) ?? null;
}

/**
 * Start tmux session "claude-main" in a systemd scope of its own, outside this
 * service's cgroup. Spawned straight from node-pty, the tmux server forked INTO the
 * service's cgroup, so every restart killed it along with the service — the
 * "persistent" TUI never survived one. A no-op when the session already exists;
 * without a user bus the `new-session -A` below still starts it, just not persistent.
 */
function ensureMainSession(tmux: string, env: NodeJS.ProcessEnv, cwd: string): void {
  try {
    execFileSync(tmux, ['has-session', '-t', '=claude-main'], { stdio: 'ignore', timeout: 5000 });
    return;
  } catch {
    /* not running yet */
  }
  // macOS has no cgroups to escape: the tmux server daemonizes and outlives a restart on its own
  if (process.platform !== 'linux') return;
  try {
    execFileSync(
      'systemd-run',
      ['--user', '--scope', '--quiet', '--collect', `--unit=claude-main-tmux-${Date.now()}`,
        tmux, 'new-session', '-d', '-s', 'claude-main', config.claudeBin],
      { env, cwd, stdio: 'ignore', timeout: 10_000 },
    );
  } catch {
    /* no systemd user session: fall through to the old in-cgroup start */
  }
}

interface OpenParams {
  ptyId: string;
  /** 'main' attaches to the always-running claude inside tmux (survives disconnects & app restarts) */
  mode: 'claude' | 'claude-resume' | 'shell' | 'main';
  cwd?: string;
  resume?: string;
  cols?: number;
  rows?: number;
}

interface PtyHandle {
  proc: pty.IPty;
  lockedSession: string | null;
}

export class PtyManager {
  private ptys = new Map<string, PtyHandle>();

  open(params: OpenParams, emit: Emit): void {
    if (this.ptys.has(params.ptyId)) throw new Error(`pty ${params.ptyId} already open`);
    const cwd = params.cwd ?? config.home;
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      PATH: `${path.join(config.home, '.local', 'bin')}:${process.env.PATH ?? ''}`,
    };

    let file: string;
    let args: string[] = [];
    let lockedSession: string | null = null;
    const tmux = params.mode === 'main' ? tmuxBin() : null;
    if (params.mode === 'main' && tmux) {
      // Persistent claude: lives in tmux session "claude-main"; closing the web tab only
      // detaches this viewer, never the TUI itself. Started outside the service first;
      // -A then just attaches (or creates it, when that start was not possible).
      ensureMainSession(tmux, env, cwd);
      file = tmux;
      args = ['new-session', '-A', '-s', 'claude-main', config.claudeBin];
    } else if (params.mode === 'main') {
      // No tmux on this machine: a plain claude that lives as long as this tab — say so.
      const note = '\x1b[33mtmux is not installed, so this claude ends when the tab closes. Install tmux (brew install tmux) for a persistent one.\x1b[0m\r\n';
      emit({ type: 'pty.data', ptyId: params.ptyId, data: Buffer.from(note, 'utf8').toString('base64') });
      file = config.claudeBin;
    } else if (params.mode === 'shell') {
      file = process.env.SHELL ?? '/bin/bash';
      args = ['-l'];
    } else {
      file = config.claudeBin;
      if (params.mode === 'claude-resume') {
        if (!params.resume) throw new Error('resume id required');
        locks.acquire(params.resume, 'pty');
        lockedSession = params.resume;
        args = ['--resume', params.resume];
      }
    }

    let proc: pty.IPty;
    try {
      proc = pty.spawn(file, args, {
        name: 'xterm-256color',
        cols: params.cols ?? 120,
        rows: params.rows ?? 32,
        cwd,
        env: env as Record<string, string>,
      });
    } catch (e) {
      // a failed spawn must not leave the session locked as "busy (pty)" until restart
      if (lockedSession) locks.release(lockedSession);
      throw e;
    }
    this.ptys.set(params.ptyId, { proc, lockedSession });

    proc.onData((data) => emit({ type: 'pty.data', ptyId: params.ptyId, data: Buffer.from(data, 'utf8').toString('base64') }));
    proc.onExit(({ exitCode }) => {
      this.dispose(params.ptyId);
      emit({ type: 'pty.exit', ptyId: params.ptyId, code: exitCode });
    });
  }

  input(ptyId: string, dataB64: string): void {
    this.ptys.get(ptyId)?.proc.write(Buffer.from(dataB64, 'base64').toString('utf8'));
  }

  resize(ptyId: string, cols: number, rows: number): void {
    if (cols > 0 && rows > 0 && cols < 1000 && rows < 1000) this.ptys.get(ptyId)?.proc.resize(cols, rows);
  }

  close(ptyId: string): void {
    const h = this.ptys.get(ptyId);
    if (!h) return;
    try {
      h.proc.kill();
    } catch {}
    this.dispose(ptyId);
  }

  closeAll(): void {
    for (const id of [...this.ptys.keys()]) this.close(id);
  }

  private dispose(ptyId: string): void {
    const h = this.ptys.get(ptyId);
    if (!h) return;
    if (h.lockedSession) locks.release(h.lockedSession);
    this.ptys.delete(ptyId);
  }
}

export const ptyManager = new PtyManager();
