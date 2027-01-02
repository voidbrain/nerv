// F-105: a pull request names itself in the backlog before it merges, so the ledger never falls behind main.
// B-370: and no implemented step is left naming no PR, on every run.
// Reads the PR number from the GitHub event (or --pr N) and looks for it in the record sources (their note fragments
// included, harness 14.6.0), the task files' `prs` and `history` entries and the reconciliation log on the branch. Skips runs with no
// PR and bot-authored PRs.
// Harness 18.1.0 (F-173-T26): and it says what its change asks for: where it goes, the kind of a rule change, a review.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apart, readRepairLines } from './repair-lines.mjs';

/** Where a PR may name itself: a record, its note fragments, a task's `prs` entry, or a reconciliation log entry. */
export const PLACES = [
  'docs/work/records/*.md',
  'docs/work/notes/<ID>/*.md',
  'docs/work/tasks/*.json (prs, history)',
  'docs/archive/reconciliation-<year>.md',
];

const files = (dir, pattern) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => pattern.test(name))
        .map((name) => join(dir, name))
    : [];

/** B-189-T03 (harness 14.6.0): the note fragments folder, beside workItems.records. */
function notesFolder(root) {
  let records = 'docs/work/records';
  try {
    records = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).workItems?.records ?? records;
  } catch {
    /* no stamp: the default folders */
  }
  return join(root, records, '..', 'notes');
}

/**
 * The files on the branch that name PR `pr`: `#N` or `/pull/N` in Markdown or a record's JSON (F-190-T01: a
 * JSON-and-prose record, harness 12.4.0), `"pr": N` (or a `"train": N` in its history) in a task file.
 */
export function findPrReferences(root, pr) {
  if (!Number.isInteger(pr) || pr < 1) throw new Error(`Invalid PR number: ${pr}`);
  const inText = new RegExp(`(?:#|/pull/)${pr}(?![0-9])`);
  const found = [];
  for (const path of [
    ...files(join(root, 'docs/work/records'), /\.(?:md|json)$/),
    // B-189-T03: a record's note fragments, in the notes folder beside workItems.records
    ...files(notesFolder(root), /^[BF]-\d{3,}$/).flatMap((dir) => files(dir, /\.md$/)),
    ...files(join(root, 'docs/archive'), /^reconciliation-\d{4}\.md$/),
  ])
    if (inText.test(readFileSync(path, 'utf8'))) found.push(shown(root, path));
  for (const path of files(join(root, 'docs/work/tasks'), /\.json$/)) {
    let task;
    try {
      task = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    // F-155-T03: a merge train names itself in the history of the steps it lands
    const history = Array.isArray(task.history) && task.history.some((e) => e?.pr === pr || e?.train === pr);
    if (history || (Array.isArray(task.prs) && task.prs.some((entry) => entry?.pr === pr)))
      found.push(shown(root, path));
  }
  return found;
}

/** B-370: the implemented steps that name no PR in `prs`, which no sweep can match to a merge and its CI. */
export function implementedWithoutPr(root) {
  const bare = [];
  for (const path of files(join(root, 'docs/work/tasks'), /\.json$/)) {
    let task;
    try {
      task = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      continue;
    }
    if (task.status === 'implemented' && !(Array.isArray(task.prs) && task.prs.length)) bare.push(task.id);
  }
  return bare;
}

/** A path relative to the root with `/` separators, the same on Windows (F-105, Windows CI 2026-11-18). */
const shown = (root, path) => relative(root, path).split(sep).join('/');

/** The PR this run checks, or why it is skipped. */
export function prFromEvent(event) {
  const pull = event?.pull_request;
  if (!pull || !Number.isInteger(pull.number)) return { skip: 'not a pull request run' };
  if (pull.user?.type === 'Bot') return { skip: `opened by ${pull.user.login ?? 'a bot'}` };
  return { pr: pull.number };
}

const RULE_PAGE = /^(?:core\/)?(?:AGENTS\.md|CLAUDE\.md|docs\/BACKLOG-RULES\.md|docs\/backlog\/.+\.md)$/;
// a rule change waits for its run (docs/agents/behaviour-checks.md): made, or before the release; never left out
const RAN = /Behaviour run:[ \t*_]*(?!(?:none|no|not|skipped|pending|later|todo)\b)[^\s*_]\S* \S+/i;
// F-173-T86: what a review line says stands on that line. One that begins as open is none, whatever follows. Any other
// names a review when a reader's verdict stands in it, or when nothing in it says that the reading is still to come, was
// not made, or asked for changes that nobody made. That something is fixed is no verdict: it only answers such changes
const REVIEW = /\b(No )?Review:[ \t*_]*(\S+ \S.*)/gi;
const BEGINS_OPEN =
  /^[\W_]*(?:pending|(?:still )?open|not (?:yet|done|made|read|reviewed|ready)|to (?:do|come|be)|todo|tbd|later|waiting|await\w*|outstanding|none)\b/i;
const NOT_READY = /\bnot (?:yet )?ready\b/i;
const TO_COME =
  /^not\b|\b(?:nobody|no[ -]one|await\w*|waits for|requested|outstanding|needed|planned|scheduled|in progress|will|comes|follows|(?:still|yet) to|to be|(?:has|was|is)(?: not|n't))\b/i;
const OPEN =
  /(?<!\b(?:nothing|none|no) (?:is |still )?)\b(?:pending|outstanding|still to come|to follow|to do|tbd|awaited|awaiting|in progress|(?:to|will) be (?:read|reviewed|approved|checked|made|done))\b/i;
const DENIED =
  /(?:\b(?:not|never|cannot)|n't) (?:(?:yet|be|been|ever|fully) )*(?:read|reviewed|approved?|checked|made|done)\b(?! by (?:the|its) (?:builder|author|writer)\b)|\bapproval (?:is |was )?(?:withheld|refused|declined)\b/i;
const MADE = /\b(?:read|reviewed|approved|checked|found|findings?|repaired)\b/i;
const VERDICT =
  /\b(?:approved?|no (?:\w+ ){0,2}(?:findings?|blockers?|must-fix))\b(?! (?:when|once|if|after|later|by then|by no)\b)/i;
const FOUND = /\bfound (?!nobody\b|no\b)/i;
const FIXED = /\b(?:repaired|mended|fixed)\b(?! (?:when|once|if|after|later|by then|yet)\b)/i;
const DENIES = /(?:\b(?:not|never|cannot|nothing|none|will|be|to|until|before|when|once)|n't)(?: \w+)?\s*$/i;
const CHANGES =
  /\bchanges? (?:\w+ )?(?:asked|requested|needed|required|wanted)\b|\b(?:asks?|asked|requests?|requested) (?:for )?changes\b|\brejected\b/i;
// words round what the line says (F-174-T26): a phrase before it, and a nit or a typo that a record carries on; a
// finding or a remark that is left may be what blocks, so it stays in the line
const PHRASE = /^[\W_]*to be (?:exact|fair|honest|precise|clear|sure)\b[\s,:]*/i;
const CARRIED =
  /(?<!\b(?:blocking|blocker|must-fix|major|serious) )\b(?:nits?|typos?) (?:(?:is|are) )?(?:to|will) be done in [BF]-\d+(?:-T\d+)?\b/gi;
/** Does this text name a review that was made, or say why it has none? */
const reviewed = (text) =>
  [...text.matchAll(REVIEW)].some(([, none, whole]) => {
    if (whole.startsWith('<')) return false; // the template, as it came
    if (none) return true;
    const line = whole.replace(PHRASE, '').replace(CARRIED, '');
    if (!/\S \S/.test(line)) return false;
    if (BEGINS_OPEN.test(line) || NOT_READY.test(line)) return false;
    const parts = line.split(/[.;,:()]/).map((part) => part.trim());
    const says = (what) =>
      parts.some((part) => {
        const at = what.exec(part)?.index ?? -1;
        return at >= 0 && !DENIES.test(part.slice(0, at));
      });
    if (says(VERDICT) || (says(FOUND) && says(FIXED))) return true;
    const open = TO_COME.exec(parts[0]);
    if (OPEN.test(line) || DENIED.test(line) || (open && !MADE.test(parts[0].slice(0, open.index)))) return false;
    return !CHANGES.test(line) || says(FIXED);
  });
const RECORDS_ONLY = /^docs\/(?:work\/|archive\/|BACKLOG\.md$)/;
const TRAIN = /^train\//;
const NO_REPAIR = /\bNo repair:[ \t*_]*[^\s*_<]\S* \S+/i;
const FINISHED = ['implemented', 'done', 'verified', 'closed'];
/**
 * F-173-T26: what a pull request says about itself. `said`: its body, its commit messages and what its records say, so
 * a push repairs a missing line. `changed`: [{ path, lines }]; `reconciles`: it moves the project to another release.
 * `finishesB`: it ends a repair; `known`: what the records of the steps it finishes said before. A copy of this file
 * that does not work these two out took half of the change, and is refused.
 * `own`: what a branch named as a train holds that no train of the lander does.
 */
export function pullProblems({ pull, stamp, changed, said, reconciles, finishesB, known, own = [] }) {
  const problems = Object.entries({ finishesB, known })
    .filter(([, value]) => value === undefined)
    .map(
      ([name]) => `It is not worked out here: ${name}. Take change() and finishedBugs() of check-pr-record.mjs too.`,
    );
  const main = stamp.defaultBranch ?? 'main',
    template = stamp.template?.path === '.',
    text = `${pull.body ?? ''}\n${said}`;
  // a draft may stand on another pull request; GitHub moves it to the default branch when that one merges
  if (pull.base?.ref && pull.base.ref !== main && !pull.draft)
    problems.push(`It goes to ${pull.base.ref}, not ${main}: merged there it would not reach ${main}.`);
  // each pull request of a train was read by itself, and a new release was read in the harness
  if ((TRAIN.test(pull.head?.ref ?? '') && !own.length) || (reconciles && !template)) return problems;
  if (own.length)
    problems.push(
      `Its branch is named as a train, and it holds what no train of the lander does: ${own.slice(0, 3).join('; ')}. It is asked like any other; name the branch otherwise.`,
    );
  const kind = /Kind of change:[\s*_]*(rule change|wording fix)/i.exec(text)?.[1].toLowerCase();
  if (changed.some((c) => RULE_PAGE.test(c.path))) {
    if (!kind)
      problems.push('It changes a rule page: say "Kind of change: rule change" or "Kind of change: wording fix".');
    if ((template || stamp.behaviour?.runner) && kind === 'rule change' && !RAN.test(text))
      problems.push(
        'A rule change names its run, or when it comes: "Behaviour run: …" (docs/agents/behaviour-checks.md).',
      );
  }
  const ours = changed.filter((c) =>
    template
      ? /^(?:core|angular|solution)\/.*\.(?:[cm]?js|ya?ml)$/.test(c.path)
      : Object.hasOwn(stamp.forked ?? {}, c.path),
  );
  // a few lines need none (docs/agents/pull-requests.md, "Independent review")
  if (ours.reduce((n, c) => n + c.lines, 0) > 10 && !reviewed(text))
    problems.push(
      `It changes ${ours[0].path}, which every project gets: name the review by somebody who did not write it ("Review: …"; one that is to come or asks for changes is none yet), or why it has none ("No review: …").`,
    );
  // F-173-T55: a repair answers the eight lines (docs/agents/repairs.md); a change of records only that finishes no B- step needs none
  if (finishesB || !changed.every((c) => RECORDS_ONLY.test(c.path))) {
    const none = NO_REPAIR.test(text.replace(/<!--[\s\S]*?(?:-->|$)/g, ''));
    if (none && finishesB)
      problems.push(
        readRepairLines(`${text}\n${known ?? ''}`).problems.length
          ? 'It finishes a B- step, which is a repair: answer the eight lines, not "No repair:".'
          : 'It has the eight lines, but it also says "No repair:" elsewhere (its description, a commit message or a record it changes): take it out, and it passes.',
      );
    else if (!none) {
      const { problems: missing } = readRepairLines(`${text}\n${known ?? ''}`);
      if (missing.length)
        problems.push(
          `A repair answers the eight lines (docs/agents/repairs.md), or says "No repair: <what it is>" when it repairs nothing: ${missing.join('; ')}.`,
        );
    }
  }
  return problems;
}

/** A line of a JSON list as the text it holds; any other line as it is. */
const plain = (line) => {
  const text = line.trim().replace(/,$/, '');
  try {
    return String(JSON.parse(text));
  } catch {
    return line;
  }
};

/** The lines that a change adds under these paths; one that only moved, or got a comma, is not new. */
function added(git, from, to, paths) {
  const lines = (git('diff', '--unified=0', '--no-renames', from, to, '--', ...paths) ?? '').split('\n');
  const of = (sign) =>
    lines.filter((l) => l[0] === sign && !l.startsWith(sign.repeat(3))).map((l) => plain(l.slice(1)));
  const gone = new Set(of('-'));
  return of('+')
    .filter((l) => !gone.has(l))
    .map(apart)
    .join('\n');
}

/** The B- steps that the branch finishes: whether each was finished before, whether it closes, and what it, its record and
 * their notes say (`text`) and gained in this change (`adds`). */
function finishedBugs(git, from, to, notes) {
  const step = (at, path) => {
    try {
      return JSON.parse(git('show', `${at}:${path}`)) ?? {};
    } catch {
      return {};
    }
  };
  const changed = git('diff', '--name-only', '--no-renames', from, to, '--', 'docs/work/tasks/B-*.json') ?? '';
  // a step that leaves docs/work/tasks ends like one that closes, unless it came back under another number
  const newTitles = (
    git('diff', '--name-only', '--no-renames', '--diff-filter=A', from, to, '--', 'docs/work/tasks/B-*.json') ?? ''
  )
    .split('\n')
    .filter(Boolean)
    .map((path) => step(to, path).title)
    .filter(Boolean);
  const after = (was, path) => {
    const is = step(to, path);
    return is.status || !was.status ? is : newTitles.includes(was.title) ? was : { ...was, status: 'closed' };
  };
  return changed
    .split('\n')
    .filter(Boolean)
    .map((path) => [step(from, path), path])
    .map(([was, path]) => [was, after(was, path), path])
    .filter(([was, is]) => was.status !== is.status && FINISHED.includes(is.status))
    .map(([was, is, path]) => {
      const lists = ['acceptance', 'evidence', 'history'].flatMap((k) => (Array.isArray(is[k]) ? is[k] : []));
      const own = [join(notes, is.parent ?? ''), join(notes, '..', 'records', `${is.parent}.md`)];
      const files = (is.parent && git('ls-tree', '-r', '--name-only', to, '--', ...own)) || '';
      const said = files
        .split('\n')
        .filter(Boolean)
        .map((file) => git('show', `${to}:${file}`));
      const text = [...lists.map((e) => apart(String(e?.text ?? e))), ...said].join('\n');
      const adds = added(git, from, to, [path, ...(is.parent ? own : [])]);
      return { before: FINISHED.includes(was.status), closes: is.status === 'closed', text, adds };
    });
}

/** The commits of a branch that are not those of a train (merge-when-green.mjs, buildTrain): a train merges its members,
 * each at the head of its pull request, and what the base gained, and changes nothing itself but records. So each merge
 * holds what git makes of its two parents, and a member is what GitHub has under its number. Whether a member was
 * reviewed is asked on its own pull request. */
function notOfTrain(git, from, to) {
  const commits = (git('log', '--first-parent', '--format=%H %P%x09%s', `${from}..${to}`) ?? '').split('\n');
  const onlyRecords = (a, b) => {
    const paths = git('diff', '--name-only', '--no-renames', a, b);
    return paths !== null && paths.split('\n').every((path) => !path || RECORDS_ONLY.test(path));
  };
  return commits.filter(Boolean).flatMap((line) => {
    const [hashes, subject] = line.split(/\t(.*)/s);
    const [hash, first, second, third] = hashes.split(' ');
    if (!second) return onlyRecords(first, hash) ? [] : [subject];
    const pr = /^Merge PR #(\d+) \(merge train\)$/.exec(subject)?.[1];
    const ref = `refs/pull/${pr}/head`;
    const heads = pr ? git('ls-remote', 'origin', ref) : '';
    // git also lists a branch whose name ends like this one
    const member = heads?.split('\n').some((l) => l === `${second}\t${ref}`);
    const known = git('merge-base', '--is-ancestor', second, from) !== null || member;
    // with a conflict git still prints the tree, and ends with 1
    const made = git.any('merge-tree', '--write-tree', '--no-messages', first, second)?.split('\n')[0];
    if (!third && known && made && onlyRecords(made, hash)) return [];
    const unasked = [!known && heads === null && 'origin did not answer', !made && 'git merge-tree did not answer'];
    return [[subject, ...unasked.filter(Boolean)].join(': ')];
  });
}

/** The change of this branch and what it says, or null outside a clone that has the base. */
function change(root, base, head, ref) {
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return r.status === 0 ? r.stdout : null;
  };
  git.any = (...args) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).stdout || null;
  // CI checks out a merge of the pull request with main as it is now, which may be past the base of the event: only what
  // the pull request itself brings counts, never what others merged meanwhile
  const [tip, own] = (git('rev-parse', 'HEAD^1', 'HEAD^2') ?? '').trim().split('\n');
  const merged = own && own === head;
  const to = merged ? own : 'HEAD';
  const from = git('merge-base', merged ? tip : base, to)?.trim();
  if (!from) return null;
  const changed = git('diff', '--numstat', '--no-renames', from, to)
    .split('\n')
    .filter(Boolean)
    .map((l) => l.split('\t'))
    .map(([more, less, path]) => ({ path, lines: (Number(more) || 0) + (Number(less) || 0) }));
  const bugs = finishedBugs(git, from, to, notesFolder(''));
  const said = [git('log', '--format=%B', `${from}..${to}`), added(git, from, to, ['docs/work'])].join('\n');
  const records = changed.every((c) => RECORDS_ONLY.test(c.path));
  const version = (text) => {
    try {
      return JSON.parse(text).version;
    } catch {
      return undefined;
    }
  };
  const was = version(git('show', `${from}:.harness.json`));
  return {
    changed,
    said,
    own: TRAIN.test(ref ?? '') ? notOfTrain(git, from, to) : [],
    known: bugs.map((b) => b.text).join('\n'),
    // a change of records only repairs nothing itself: a step that was finished before was asked then (a daily sweep
    // closes it), and one that was never built says why it closes, in this change. With code beside it, it is a repair
    finishesB: bugs.some((b) => !(records && (b.before || (b.closes && NO_REPAIR.test(b.adds))))),
    reconciles: was !== undefined && was !== version(git('show', `${to}:.harness.json`)),
  };
}

function main(argv, env) {
  const bare = implementedWithoutPr(process.cwd());
  if (bare.length) {
    console.error(
      `${bare.join(', ')}: implemented but names no PR in "prs". Name the PR that implemented each step, or set it back ` +
        'to planned with the reason (B-370).',
    );
    return 1;
  }
  const flag = argv.indexOf('--pr');
  let target, pull;
  if (flag >= 0) {
    const pr = Number(argv[flag + 1]);
    if (!Number.isInteger(pr) || pr < 1) {
      console.error(`--pr needs a PR number, got ${argv[flag + 1] ?? 'nothing'}.`);
      return 1;
    }
    target = { pr };
  } else if (env.GITHUB_EVENT_PATH && existsSync(env.GITHUB_EVENT_PATH))
    ({ target, pull } = ((event) => ({ target: prFromEvent(event), pull: event.pull_request }))(
      JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8')),
    ));
  else target = { skip: 'no pull request event' };
  if ('skip' in target) {
    console.log(`PR record check skipped: ${target.skip}.`);
    return 0;
  }
  const here = pull?.base && change(process.cwd(), pull.base.sha, pull.head?.sha, pull.head?.ref);
  if (here) {
    const stamp = existsSync('.harness.json') ? JSON.parse(readFileSync('.harness.json', 'utf8')) : {};
    const problems = pullProblems({ pull, stamp, ...here });
    if (problems.length) {
      console.error(problems.join('\n'));
      console.error('In the description it counts at the next push; in a commit message at once.');
      return 1;
    }
  }
  const found = findPrReferences(process.cwd(), target.pr);
  if (found.length) {
    console.log(`PR #${target.pr} is named in ${found.join(', ')}.`);
    return 0;
  }
  console.error(
    `PR #${target.pr} is named in no record. Name it by number in the record it changes (a link to /pull/${target.pr}), ` +
      `in its task file's "prs", or, for a change with no product record, in the reconciliation log entry: ${PLACES.join('; ')}. ` +
      'Push that before the checks finish (AGENTS.md, "What the agent does on its own").',
  );
  return 1;
}

const direct = (() => {
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1] ?? '');
  } catch {
    return false;
  }
})();
if (direct) process.exitCode = main(process.argv.slice(2), process.env);
