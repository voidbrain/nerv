// @ts-check
// F-256-T86: a step cannot close while an approved decision stands only in its text. An acceptance line that begins with
// the owner and a day ("Owner 2026-12-30: ...") and has a word of a decision (decided, approved, always, never, rule and
// the like) is taken for one; the step then names a Markdown page of docs/ outside docs/work/ and docs/archive/ in its
// acceptance, or says where the decision is shown. A decision in
// other words, or in a line that begins another way, is not seen. NERV's own tool: tools/work-items.mjs is copied from
// the Harness, so check:work runs this one beside it. NERV's own closing (src/queue-sweep.ts) keeps such a step.
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OWNER_WORDS = /^\s*Owner\s+\d{4}-\d{2}-\d{2}\b.*\b(decision|decided|approv\w*|standing|always|never|rule)\b/i;
const OFFICIAL_PAGE = /\bdocs\/(?!(?:work|archive)\/)[\w./-]+\.md\b|\bshown in\b|\bnot shown\b/i;

/**
 * The dated decisions of the owner among a step's acceptance lines, when none of the lines names an official page.
 * @param {readonly string[]} lines
 * @returns {string[]}
 */
export const decisionsIn = (lines) =>
  lines.some((l) => OFFICIAL_PAGE.test(l)) ? [] : lines.filter((l) => OWNER_WORDS.test(l));

/**
 * `ID: sentence` for each closed step whose dated decision of the owner stands in its acceptance lines alone.
 * @param {readonly { id: string, status: string, acceptance?: string[] }[]} tasks
 * @returns {string[]}
 */
export function stepDecisions(tasks) {
  return tasks.flatMap((t) =>
    t.status === 'closed'
      ? decisionsIn(t.acceptance ?? []).map(
          (line) => `${t.id}: ${line.length > 160 ? `${line.slice(0, 157)}...` : line}`,
        )
      : [],
  );
}

const LIST = 'docs/decisions-in-steps.json';

/**
 * The steps the list names where this branch left main; null when the list is not there yet. Throws when main cannot be
 * read: nobody then knows what was listed before.
 * @returns {string[] | null}
 */
function listedOnMain() {
  const git = (/** @type {string[]} */ ...args) => {
    const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (r.status !== 0) throw new Error((r.stderr || r.error?.message || `git ${args[0]} gave no answer`).trim());
    return r.stdout;
  };
  const base = git('merge-base', 'HEAD', 'origin/main').trim();
  if (!git('ls-tree', '--name-only', base, '--', LIST).trim()) return null;
  return JSON.parse(git('show', `${base}:${LIST}`)).steps;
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
  /** @type {{ steps: string[] }} The steps closed before this check. */
  const { steps: known } = JSON.parse(readFileSync(LIST, 'utf8'));
  const held = new Set(found.map((line) => line.slice(0, line.indexOf(':'))));
  const fresh = found.filter((line) => !known.includes(line.slice(0, line.indexOf(':'))));
  const settled = known.filter((id) => !held.has(id));
  /** @type {string[]} */
  let added = [];
  let unread = '';
  try {
    const before = listedOnMain();
    if (before) added = known.filter((id) => !before.includes(id));
  } catch (e) {
    unread = e instanceof Error ? e.message : String(e);
  }
  if (unread) console.error(`${LIST} is held against main, and main cannot be read: ${unread}`);
  if (added.length)
    console.error(
      `${LIST} only gets shorter: main does not list ${added.join(', ')}. Put the decision in its official page and name that page in the step.`,
    );
  if (fresh.length)
    console.error(
      `A closed step holds a decision of the owner only in its text. Put it in its official page (docs/decisions/standing-decisions.md, or the page of its part) and name that page in the step:\n${fresh.join('\n')}`,
    );
  if (settled.length)
    console.error(
      `${LIST} only gets shorter: take out what holds no such decision any more: ${settled.join(', ')}`,
    );
  if (fresh.length || settled.length || added.length || unread) process.exitCode = 1;
  else console.log(`No step closed with a decision only in its text; ${known.length} from before the check are listed.`);
}
