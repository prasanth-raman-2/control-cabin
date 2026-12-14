import chokidar from 'chokidar';
import path from 'node:path';
import { config } from './config.js';
import { broadcast } from './ws.js';

/** Push external file changes (SSH edits, Claude's own writes) to open UIs. */
export function startWatcher(): void {
  const targets = [
    path.join(config.claudeDir, 'settings.json'),
    path.join(config.claudeDir, 'CLAUDE.md'),
    path.join(config.claudeDir, 'skills'),
    path.join(config.claudeDir, 'agents'),
  ];
  const watcher = chokidar.watch(targets, {
    ignoreInitial: true,
    depth: 4,
    awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
  });
  // memory dirs: watch the projects root but only react to memory/*.md
  const memWatcher = chokidar.watch(path.join(config.claudeDir, 'projects'), {
    ignoreInitial: true,
    depth: 3,
    ignored: (p: string, stats?: any) => !!stats?.isFile() && !p.includes(`${path.sep}memory${path.sep}`),
    awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 },
  });
  const emit = (event: string) => (p: string) => broadcast({ type: 'config.changed', event, path: p });
  for (const w of [watcher, memWatcher]) {
    w.on('add', emit('add')).on('change', emit('change')).on('unlink', emit('unlink'));
    w.on('error', () => {});
  }
}
