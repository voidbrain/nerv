// F-256-T86: a step cannot close while an approved decision stands only in its text. An acceptance line that holds the
// owner's words with a date ("Owner 2026-12-30: ...") is a decision; a closed step must also name the official page that
// holds it (a docs/ page outside docs/work/, or standing-decisions). NERV's own tool: tools/work-items.mjs is copied from
// the Harness, so check:work runs this one beside it, as it runs tools/check-worded-waits.mjs.
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OWNER_WORDS = /^\s*Owner\s+\d{4}-\d{2}-\d{2}\b.*\b(decision|decided|approv\w*|standing|always|never|rule)\b/i;
const OFFICIAL_PAGE = /standing-decisions|\bdocs\/(?!work\/)[\w./-]+|\bshown in\b|\bnot shown\b/i;

/** `ID: sentence` for each closed step whose dated decision of the owner stands in its acceptance lines alone. */
export function stepDecisions(tasks) {
  return tasks.flatMap((t) => {
    if (t.status !== 'closed') return [];
    const lines = t.acceptance ?? [];
    if (lines.some((l) => OFFICIAL_PAGE.test(l))) return [];
    return lines
      .filter((line) => OWNER_WORDS.test(line))
      .map((line) => `${t.id}: ${line.length > 160 ? `${line.slice(0, 157)}...` : line}`);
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
  const found = stepDecisions(files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))));
  if (found.length) {
    // A warning, not a failure: closed steps from before this check hold such lines, and one wrongly closed is mended, not blocked.
    console.warn(
      `! ${found.length} closed step(s) hold an approved decision only in their text; put it in its official page (docs/decisions/standing-decisions.md or the page of its part) and name the page in the step:\n${found.join('\n')}`,
    );
  } else console.log('No closed step holds a decision only in its text.');
}
