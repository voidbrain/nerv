// @ts-check
// F-258-T10: the estimator's weekly run, which NERV starts (src/estimator.ts); plain code, no model. It makes the
// proposal of new hours, keeps it as its proof (tools/estimate-proposal.mjs --check makes it again) and, for each project
// without a doubt (src/hours-doubts.ts), opens a normal pull request with the numbers. It never merges, and it never
// writes the first new hours of a project: a person starts those. What it did is one JSON object on standard output.
// It stands in --report after each
// project, so a run that is cut off loses no number. The switch (autoEstimate in config.json of --home) is asked again
// before each project, before its push and before its pull request.
// Usage: node tools/estimate-weekly.mjs --save FILE [--report FILE] [--open PROJECT,PROJECT --home DIR] [--clones DIR] [--db FILE] [--index FILE]
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { readConfig } from '../src/config.ts';
import { HOURS_BRANCH, hoursDoubt } from '../src/hours-doubts.ts';
import { runRemoteGitSync } from '../src/remote-git.ts';
import { gitCommandEnv } from '../src/tool-path.ts';
import {
  fetchedAt,
  inWork,
  make,
  newestMains,
  PROOF,
  risesOf,
  risesText,
  saysBefore,
  textOf,
  WORDS,
  write,
} from './estimate-make.mjs';
import { git, SOURCES } from './step-evidence.mjs';

/** The folder of each project's copy, in the folder for temporary files. */
const FOLDER = 'nerv-new-hours-';
const HOUR = 3_600_000;
const TIME = { timeoutMs: 120_000 };
const OWNER = 'voidbrain';
/** The most pull requests asked for one branch. */
const MOST = 1000;
/** The GitHub CLI, its standard output. @param {string[]} args @param {string} [cwd] */
const asked = (args, cwd) =>
  execFileSync('gh', args, { cwd, env: gitCommandEnv(), encoding: 'utf8', timeout: 60_000, stdio: 'pipe' });

/** @typedef {ReturnType<typeof make>} Proposal */
/** @param {unknown} e */
const reason = (e) => {
  const said = /** @type {{ stderr?: unknown }} */ (e).stderr;
  return (String(said ?? '').trim() || (e instanceof Error ? e.message : String(e))).slice(0, 300);
};

/** What a run that was cut off left on this Mac; one of the last hour may be at work. */
function clearFolders() {
  for (const name of readdirSync(tmpdir()).filter((n) => n.startsWith(FOLDER))) {
    const folder = join(tmpdir(), name);
    if (Date.now() - statSync(folder).mtimeMs > HOUR) rmSync(folder, { recursive: true, force: true });
  }
}

/** A file that is there whole or not at all. @param {string} file @param {object} value */
function writeWhole(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.new`, JSON.stringify(value));
  renameSync(`${file}.new`, file);
}

/**
 * The pull request of a branch of ours, open or not; null when it has none. It throws when nobody can tell: GitHub did
 * not answer, or its list is full.
 * @param {string} project @param {string} branch @returns {number | null}
 */
function pullRequestOf(project, branch) {
  const args = ['pr', 'list', '--repo', `${OWNER}/${project}`, '--head', branch, '--state', 'all'];
  /** @type {{ number: number, isCrossRepository: boolean }[]} */
  const list = JSON.parse(asked([...args, '--limit', String(MOST), '--json', 'number,isCrossRepository']));
  if (list.length >= MOST) throw Error(`${branch} has too many pull requests to tell which is ours`);
  return list.find((p) => !p.isCrossRepository)?.number ?? null;
}

/**
 * Deletes a branch while it is still at this commit: one that somebody added to stays, and git says so.
 * @param {string} url @param {string} branch @param {string} sha @param {string} cwd
 */
function deleteBranch(url, branch, sha, cwd) {
  const ref = `refs/heads/${branch}`;
  runRemoteGitSync(['push', '-q', `--force-with-lease=${ref}:${sha}`, url, `:${ref}`], {
    cwd,
    env: gitCommandEnv(),
    ...TIME,
  });
}

/**
 * The commits NERV pushed that have no pull request yet, by project and branch: written down before each push, so only
 * what NERV made is ever deleted.
 * @param {string} file
 */
function pushedBook(file) {
  /** @returns {Record<string, Record<string, string[]>>} */
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  /** @param {string} project @param {string} branch @param {string[]} shas none: it is forgotten */
  const keep = (project, branch, shas) => {
    const { [project]: own = {}, ...others } = read();
    const { [branch]: _, ...rest } = own;
    const left = shas.length ? { ...rest, [branch]: shas } : rest;
    writeWhole(file, { ...others, ...(Object.keys(left).length ? { [project]: left } : {}) });
  };
  const of = (/** @type {string} */ project) => read()[project] ?? {};
  return {
    of,
    /** A second run of a day may push the same branch, and a push that failed may have arrived: each is kept. */
    add: (/** @type {string} */ project, /** @type {string} */ branch, /** @type {string} */ sha) =>
      keep(project, branch, [...(of(project)[branch] ?? []), sha]),
    forget: (/** @type {string} */ project, /** @type {string} */ branch) => keep(project, branch, []),
  };
}

/**
 * What a run that was cut off left on GitHub: a branch that NERV pushed, still at that commit, which never got a pull
 * request. One of today may be at work.
 * @param {string} project @param {string} clone @param {string} today @param {ReturnType<typeof pushedBook>} book
 */
function clearBranches(project, clone, today, book) {
  for (const [branch, shas] of Object.entries(book.of(project))) {
    if (branch.slice(HOURS_BRANCH.length) >= today) continue;
    // By its address, so that nothing is written in the clone of the live index.
    const url = git(clone, ['remote', 'get-url', 'origin']).trim();
    const at = { cwd: clone, env: gitCommandEnv(), ...TIME };
    const head = runRemoteGitSync(['ls-remote', url, `refs/heads/${branch}`], { ...at, encoding: 'utf8' });
    const sha = head.split('\t')[0] ?? '';
    // Gone, or somebody went on with it: it is not NERV's any more.
    if (shas.includes(sha) && !pullRequestOf(project, branch)) deleteBranch(url, branch, sha, clone);
    book.forget(project, branch);
  }
}

/**
 * One project's pull request, from a copy of its own that is thrown away.
 * @param {Proposal} p @param {Proposal['projects'][number]} own @param {string} clone @param {string} db
 * @param {() => boolean} on the switch, as it is now; it throws when it cannot be read
 * @param {(pr: number, taken: number) => void} opened called as soon as it is open
 * @param {ReturnType<typeof pushedBook>} book
 * @returns {Promise<{ pr: number | null, doubt: 'open' | 'off' | 'refused' | 'failed' | null, why: string | null, taken: number }>}
 */
async function openPullRequest(p, own, clone, db, on, opened, book) {
  const folder = mkdtempSync(join(tmpdir(), FOLDER));
  const repo = join(folder, 'repo');
  const env = gitCommandEnv();
  /** @param {string[]} args */
  const gh = (...args) => asked(args, repo);
  const remote = (/** @type {string[]} */ ...args) => runRemoteGitSync(args, { cwd: repo, env, ...TIME });
  const day = p.at.slice(0, 10);
  const branch = `${HOURS_BRANCH}${day}`;
  let pushed = '';
  let taken = 0;
  /** Takes the pushed branch away, unless it has a pull request: its number then. */
  const takeBack = () => {
    const has = pullRequestOf(own.project, branch);
    if (!has) deleteBranch('origin', branch, pushed, repo);
    book.forget(own.project, branch);
    pushed = '';
    return has;
  };
  /** @type {number | null} */
  let pr = null;
  try {
    // Its objects are the clone's; nothing is written there.
    git(folder, ['clone', '-q', '--shared', '--no-checkout', clone, repo]);
    git(repo, ['checkout', '-q', '-b', branch, String(p.commits[own.project])]);
    git(repo, ['remote', 'set-url', 'origin', git(clone, ['remote', 'get-url', 'origin']).trim()]);
    const fields = 'number,headRefName,isCrossRepository';
    /** @type {{ number: number, headRefName: string, isCrossRepository: boolean }[]} */
    const open = JSON.parse(gh('pr', 'list', '--state', 'open', '--limit', '200', '--json', fields));
    // One from a copy of somebody else is not ours, whatever its name.
    const last = open.find((o) => !o.isCrossRepository && o.headRefName.startsWith(HOURS_BRANCH));
    if (last) return { pr: null, doubt: 'open', why: `#${last.number}`, taken };
    const isTaken = await inWork(own.project, db);
    let wrote = 0;
    try {
      const o = { review: null, writer: 'NERV', ownerSaidYes: false, taken: isTaken, project: own.project };
      ({ wrote, taken } = write(repo, p, o));
    } catch (e) {
      return { pr: null, doubt: 'refused', why: reason(e), taken };
    }
    if (!wrote) return { pr: null, doubt: null, why: null, taken };
    // Records of few steps land unread; with this file (src/review-class.ts) new hours always wait for a reader. It names
    // this project only, and each week writes it anew.
    const { project, before, after, lines } = own;
    const proof = { at: p.at, digest: p.digest, commit: p.commits[project], project, before, after, lines };
    writeFileSync(join(repo, PROOF), `${JSON.stringify(proof, null, 2)}\n`);
    const title = `docs: new hours for ${wrote} open steps, from the real hours of closed ones`;
    const commit = (/** @type {string} */ message) => {
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', message]);
    };
    commit(title);
    if (!on()) return { pr: null, doubt: 'off', why: null, taken };
    const sha = git(repo, ['rev-parse', 'HEAD']).trim();
    book.add(project, branch, sha);
    remote('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    pushed = sha;
    if (!on()) {
      pr = takeBack();
      return { pr, doubt: 'off', why: null, taken };
    }
    const body = [
      textOf({ at: p.at, samples: p.samples, projects: [own] }, WORDS.en),
      ...(taken ? [`- Steps in work, left as they are: ${taken}. Next week takes them.`] : []),
      ...risesText(risesOf(own.lines), WORDS.en),
      '',
      'Made by NERV once a week, by plain code, from the working time of closed steps. The hours before stand in the basis of each step; lower hours are not finished work.',
      `Proof: the proposal of ${p.at}, digest ${p.digest}.`,
    ].join('\n');
    const url = gh('pr', 'create', '--head', branch, '--base', 'main', '--title', title, '--body', body).trim();
    pr = Number(/\/pull\/(\d+)\s*$/.exec(url)?.[1]) || null;
    if (!pr) throw Error(`GitHub named no pull request: ${url}`);
    pushed = ''; // it is open now: whatever comes, its branch stays
    opened(pr, taken);
    book.forget(project, branch);
    // A pull request names itself in the backlog (check:pr-record), here in the log: named in a step, it would keep the
    // step out of the queues.
    const log = join(repo, 'docs/archive', `reconciliation-${day.slice(0, 4)}.md`);
    mkdirSync(dirname(log), { recursive: true });
    if (!existsSync(log)) writeFileSync(log, `# Reconciliation log ${day.slice(0, 4)}\n`);
    appendFileSync(
      log,
      `\n## ${day}: new hours of open steps\n\nPR #${pr}: new hours for ${wrote} open steps, from closed ones.\n`,
    );
    commit(`docs: name pull request #${pr} in the log`);
    remote('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    return { pr, doubt: null, why: null, taken };
  } catch (e) {
    if (pushed)
      try {
        // `gh` may have been cut off after GitHub opened it. Cut off at its own limit, it may open it still.
        if (/** @type {{ code?: string }} */ (e).code !== 'ETIMEDOUT') pr = takeBack();
        else pr = pullRequestOf(own.project, branch);
      } catch {
        // Nobody can tell: the branch stays. The first error is the one to report, and a later run looks again.
      }
    return { pr, doubt: 'failed', why: reason(e), taken };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** @param {string[]} argv */
async function main(argv) {
  const { values: o } = parseArgs({
    args: argv,
    options: {
      save: { type: 'string' },
      report: { type: 'string' },
      home: { type: 'string' },
      open: { type: 'string', default: '' },
      clones: { type: 'string', default: join(homedir(), '.coordinator-index', 'clones') },
      ...SOURCES,
    },
  });
  if (!o.save) throw Error('--save names the file of the proposal, its proof.');
  const p = make(o, { at: new Date().toISOString(), commits: newestMains(o.clones, o.index) });
  mkdirSync(dirname(o.save), { recursive: true });
  writeFileSync(o.save, `${JSON.stringify(p, null, 2)}\n`);
  const index = saysBefore(o.index);
  const may = o.open.split(',').filter(Boolean);
  const { at, digest, samples, commits } = p;
  /** @type {import('../src/week-run.ts').WeekRun} */
  const run = {
    at,
    digest,
    samples,
    index,
    commits,
    projects: [],
    todo: [...new Set([...Object.keys(commits), ...may])],
    fetched: fetchedAt(o.index, Object.keys(commits)),
  };
  const report = () => {
    if (!o.report) return;
    writeWhole(o.report, run);
  };
  /** @param {import('../src/week-run.ts').WeekRun['projects'][number]} done */
  const ended = (done) => {
    run.projects = [...run.projects.filter((x) => x.project !== done.project), done];
    run.todo = run.todo.filter((n) => n !== done.project);
    report();
  };
  report();
  const { home } = o;
  if (may.length && !home) throw Error('--open needs --home, the folder with the switch.');
  const book = pushedBook(join(String(home), 'estimates', 'pushed-branches.json'));
  const on = () => readConfig(String(home)).autoEstimate !== false;
  /** @param {Proposal['projects'][number]} own */
  const work = async (own, /** @type {(pr: number, taken: number) => void} */ opened) => {
    const doubt = own.lines.length ? hoursDoubt(own, { samples, index }) : null;
    const none = { pr: null, doubt, why: null, taken: 0 };
    if (!may.includes(own.project)) return none;
    const clone = join(o.clones, `${own.project}.git`);
    try {
      if (!on()) return { ...none, doubt: own.lines.length ? /** @type {const} */ ('off') : null };
      clearBranches(own.project, clone, at.slice(0, 10), book);
    } catch (e) {
      return { ...none, doubt: /** @type {const} */ ('failed'), why: reason(e) };
    }
    return doubt || !own.lines.length ? none : openPullRequest(p, own, clone, o.db, on, opened, book);
  };
  if (may.length) clearFolders();
  for (const own of p.projects) {
    const { project, before, after, few, lines } = own;
    // Told whatever else happened: a rise is never written by this run, and never left unsaid.
    const what = { project, before, after, changed: lines.length, few, waiting: risesOf(lines) };
    // It is still to do, for its log; its number is kept from now on.
    const opened = (/** @type {number} */ pr, /** @type {number} */ taken) => {
      run.projects.push({ ...what, pr, doubt: null, why: null, taken });
      report();
    };
    ended({ ...what, ...(await work(own, opened)) });
  }
  // A project NERV works in whose clone is not there was not read: it is named, never left out.
  const none = { before: 0, after: 0, changed: 0, few: 0, pr: null, taken: 0, waiting: [] };
  const why = 'its clone in the live index was not read';
  for (const project of may) if (!(project in commits)) ended({ project, ...none, doubt: 'failed', why });
  console.log(JSON.stringify(run));
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
