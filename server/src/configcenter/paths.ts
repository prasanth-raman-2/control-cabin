import path from 'node:path';
import { config } from '../config.js';

/** Validate a project directory param: absolute, inside $HOME, no traversal tricks. */
export function projectDir(dir: string): string {
  const abs = path.resolve(dir);
  if (!abs.startsWith(config.home + path.sep) && abs !== config.home) throw new Error('project dir must be inside home');
  return abs;
}

/** Simple name guard for skills/agents/memory file slugs. */
export function safeName(name: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name) || name.includes('..')) throw new Error(`bad name: ${name}`);
  return name;
}

export const userPaths = {
  settings: path.join(config.claudeDir, 'settings.json'),
  claudeMd: path.join(config.claudeDir, 'CLAUDE.md'),
  skillsDir: path.join(config.claudeDir, 'skills'),
  agentsDir: path.join(config.claudeDir, 'agents'),
  projectsDir: path.join(config.claudeDir, 'projects'),
};

export function projPaths(dir: string) {
  const d = projectDir(dir);
  return {
    settings: path.join(d, '.claude', 'settings.json'),
    settingsLocal: path.join(d, '.claude', 'settings.local.json'),
    claudeMd: path.join(d, 'CLAUDE.md'),
    claudeLocalMd: path.join(d, 'CLAUDE.local.md'),
    dotClaudeMd: path.join(d, '.claude', 'CLAUDE.md'),
    rulesDir: path.join(d, '.claude', 'rules'),
    skillsDir: path.join(d, '.claude', 'skills'),
    agentsDir: path.join(d, '.claude', 'agents'),
    mcpJson: path.join(d, '.mcp.json'),
  };
}
