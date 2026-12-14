/**
 * One-off maintenance: shrink event rows written before the storage cap existed.
 *
 *   node dist/compact-events.js            # dry run — prints what it would do
 *   node dist/compact-events.js --apply    # rewrite the oversized rows, then VACUUM
 *
 * Only the replay copy is touched, and only inside oversized blocks (a 600 KB grep
 * dump inside a tool_result). `stream-dump.jsonl` keeps the original bytes, so this
 * costs history nobody was ever going to read inside a collapsed tool card.
 * The monthly maintenance job (maintenance.ts) runs the same pass on its own.
 */
import { compactOversizedEvents, rawDb } from './db.js';

const apply = process.argv.includes('--apply');
const { rows, changed, before, after, byChat } = compactOversizedEvents(apply);

const mb = (n: number) => (n / 1048576).toFixed(2) + ' MB';
console.log(`${apply ? 'compacted' : 'would compact'} ${changed} of ${rows} oversized rows`);
console.log(`  ${mb(before)} → ${mb(after)}  (${mb(before - after)} recovered)`);
for (const [chatId, acc] of [...byChat.entries()].sort((a, b) => b[1].saved - a[1].saved).slice(0, 10)) {
  console.log(`  ${chatId.padEnd(24)} ${String(acc.rows).padStart(4)} rows  −${mb(acc.saved)}`);
}

if (apply) {
  rawDb().exec('VACUUM');
  console.log('vacuumed; the file on disk is now the smaller size too');
} else {
  console.log('\ndry run — nothing was written. Re-run with --apply to do it.');
}
process.exit(0);
