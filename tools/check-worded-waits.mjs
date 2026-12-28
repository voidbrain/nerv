// B-467-T07: after check:work, a warning for each planned step that waits only in its own words. A queue leaves such a
// step out (src/queue-undoable.ts, the one place of the rule), so its author is told first. Never a failure.
// NERV's own tool: tools/work-items.mjs is copied from the Harness.
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNDOABLE_WORDS, undoableNeed } from '../src/queue-undoable.ts';

const WORDED = new Set(['later', 'model', 'through']);
const SETTLED = new Set(['closed', 'implemented']);

/** `ID (why)` for each planned step of `tasks` that waits only in its words; the owner's own steps are not given to a queue. */
export function wordedWaits(tasks) {
  const isOpen = (id) => tasks.some((t) => (t.id === id || t.id.startsWith(`${id}-T`)) && !SETTLED.has(t.status));
  return tasks.flatMap((t) => {
    if (!['planned', 'ready'].includes(t.status) || t.effort?.ownerKind) return [];
    const need = undoableNeed(t, isOpen);
    return WORDED.has(need) ? [`${t.id} (${UNDOABLE_WORDS[need]})`] : [];
  });
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) {
  const dir = 'docs/work/tasks';
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  const found = wordedWaits(files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))));
  if (found.length)
    console.warn(
      `! ${found.length} planned step(s) wait only in their own words, so a queue leaves them out; put the wait in dependsOn or notBefore, or say that it is over: ${found.join(', ')}`,
    );
  else console.log('No planned step waits only in its own words.');
}
