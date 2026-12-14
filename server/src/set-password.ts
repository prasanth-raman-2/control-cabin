// Usage: node dist/set-password.js <new-password>
import argon2 from 'argon2';
import { promises as fs } from 'node:fs';
import { config } from './config.js';

const pw = process.argv[2];
if (!pw || pw.length < 8) {
  console.error('usage: node dist/set-password.js <password, min 8 chars>');
  process.exit(1);
}
const hash = await argon2.hash(pw);
let env = '';
try {
  env = await fs.readFile(config.envFile, 'utf8');
} catch {}
const lines = env.split('\n').filter((l) => l && !l.startsWith('APP_PASSWORD_HASH='));
lines.push(`APP_PASSWORD_HASH=${hash}`);
await fs.writeFile(config.envFile, lines.join('\n') + '\n', { mode: 0o600 });
console.log('password updated; restart the service');
