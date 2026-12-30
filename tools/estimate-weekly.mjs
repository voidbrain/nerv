// @ts-check
// F-258-T10: the estimator's weekly run, which NERV starts (src/estimator.ts); plain code, no model. It makes the
// proposal of new hours, keeps it as its proof (tools/estimate-proposal.mjs --check makes it again) and, for each project
// without a doubt (src/hours-doubts.ts), opens a normal pull request with the numbers. It never merges, and it never
// writes the first new hours of a project: a person starts those. What it did is one JSON object on standard output.
// Usage: node tools/estimate-weekly.mjs --save FILE [--open PROJECT,PROJECT] [--clones DIR] [--db FILE] [--index FILE]
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { hoursDoubt } from '../src/hours-doubts.ts';
import { runRemoteGitSync } from '../src/remote-git.ts';
import { gitCommandEnv } from '../src/tool-path.ts';
import { make, newestMains, saysBefore, textOf, WORDS, write } from './estimate-make.mjs';
import { git, SOURCES } from './step-evidence.mjs';

const BRANCH = 'estimate/new-hours-';
const TIME = { timeoutMs: 120_000 };

/** @typedef {ReturnType<typeof make>} Proposal */
/** @param {unknown} e */
const reason = (e) => {
  const said = /** @type {{ stderr?: unknown }} */ (e).stderr;
  return (String(said ?? '').trim() || (e instanceof Error ? e.message : String(e))).slice(0, 300);
};

/**
 * One project's pull request, from a copy of its own that is thrown away.
 * @param {Proposal} p @param {Proposal['projects'][number]} own @param {string} clone
 * @returns {{ pr: number | null, doubt: 'open' | 'refused' | 'failed' | null, why: string | null }}
 */
function openPullRequest(p, own, clone) {
  const folder = mkdtempSync(join(tmpdir(), 'nerv-new-hours-'));
  const repo = join(folder, 'repo');
  const env = gitCommandEnv();
  /** @param {string[]} args */
  const gh = (...args) =>
    execFileSync('gh', args, { cwd: repo, env, encoding: 'utf8', timeout: 60_000, stdio: 'pipe' });
  const remote = (/** @type {string[]} */ ...args) => runRemoteGitSync(args, { cwd: repo, env, ...TIME });
  const day = p.at.slice(0, 10);
  const branch = `${BRANCH}${day}`;
  let pushed = false;
  /** @type {number | null} */
  let pr = null;
  try {
    // Its objects are the clone's; nothing is written there.
    git(folder, ['clone', '-q', '--shared', '--no-checkout', clone, repo]);
    git(repo, ['checkout', '-q', '-b', branch, String(p.commits[own.project])]);
    git(repo, ['remote', 'set-url', 'origin', git(clone, ['remote', 'get-url', 'origin']).trim()]);
    /** @type {{ number: number, headRefName: string }[]} */
    const open = JSON.parse(gh('pr', 'list', '--state', 'open', '--limit', '200', '--json', 'number,headRefName'));
    const last = open.find((o) => o.headRefName.startsWith(BRANCH));
    if (last) return { pr: null, doubt: 'open', why: `#${last.number}` };
    let wrote = 0;
    try {
      ({ wrote } = write(repo, p, { review: null, writer: 'NERV', ownerSaidYes: false, project: own.project }));
    } catch (e) {
      return { pr: null, doubt: 'refused', why: reason(e) };
    }
    if (!wrote) return { pr: null, doubt: null, why: null };
    // Records of few steps land unread; with this file (src/review-class.ts) new hours always wait for a reader. It names
    // this project only, and each week writes it anew.
    const { project, before, after, lines } = own;
    const proof = { at: p.at, digest: p.digest, commit: p.commits[project], project, before, after, lines };
    writeFileSync(join(repo, 'docs/work/hours-proposal.json'), `${JSON.stringify(proof, null, 2)}\n`);
    const title = `docs: new hours for ${wrote} open steps, from the real hours of closed ones`;
    const commit = (/** @type {string} */ message) => {
      git(repo, ['add', '-A']);
      git(repo, ['commit', '-q', '-m', message]);
    };
    commit(title);
    remote('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    pushed = true;
    const body = [
      textOf({ at: p.at, samples: p.samples, projects: [own] }, WORDS.en),
      '',
      'Made by NERV once a week, by plain code, from the working time of closed steps. The hours before stand in the basis of each step; lower hours are not finished work.',
      `Proof: the proposal of ${p.at}, digest ${p.digest}.`,
    ].join('\n');
    const url = gh('pr', 'create', '--head', branch, '--base', 'main', '--title', title, '--body', body).trim();
    pr = Number(/\/pull\/(\d+)\s*$/.exec(url)?.[1]) || null;
    if (!pr) throw Error(`GitHub named no pull request: ${url}`);
    // A pull request names itself in the backlog (check:pr-record), here in the log: named in a step, it would keep the
    // step out of the queues.
    const log = join(repo, 'docs/archive', `reconciliation-${day.slice(0, 4)}.md`);
    mkdirSync(dirname(log), { recursive: true });
    if (!existsSync(log)) writeFileSync(log, `# Reconciliation log ${day.slice(0, 4)}\n`);
    appendFileSync(
      log,
      `\n## ${day}: new hours of open steps\n\nPR #${pr}: new hours for ${wrote} open steps, from closed ones.\n`,
    );
    pushed = false; // it is open now: whatever comes, its branch stays
    commit(`docs: name pull request #${pr} in the log`);
    remote('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
    return { pr, doubt: null, why: null };
  } catch (e) {
    if (pushed)
      try {
        remote('push', '-q', 'origin', '--delete', branch);
      } catch {
        // The first error is the one to report.
      }
    return { pr, doubt: 'failed', why: reason(e) };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** @param {string[]} argv */
function main(argv) {
  const { values: o } = parseArgs({
    args: argv,
    options: {
      save: { type: 'string' },
      open: { type: 'string', default: '' },
      clones: { type: 'string', default: join(homedir(), '.coordinator-index', 'clones') },
      ...SOURCES,
    },
  });
  if (!o.save) throw Error('--save names the file of the proposal, its proof.');
  const p = make(o, { at: new Date().toISOString(), commits: newestMains(o.clones, o.index) });
  mkdirSync(dirname(o.save), { recursive: true });
  writeFileSync(o.save, `${JSON.stringify(p, null, 2)}\n`);
  const all = { samples: p.samples, index: saysBefore(o.index) };
  const may = o.open.split(',');
  const projects = p.projects.map((own) => {
    const { project, before, after, few, lines } = own;
    const doubt = lines.length ? hoursDoubt(own, all) : null;
    const said =
      doubt || !lines.length || !may.includes(project)
        ? { pr: null, doubt, why: null }
        : openPullRequest(p, own, join(o.clones, `${project}.git`));
    return { project, before, after, changed: lines.length, few, ...said };
  });
  // A project NERV works in whose clone is not there was not read: it is named, never left out.
  const none = { before: 0, after: 0, changed: 0, few: 0, pr: null };
  const why = 'its clone in the live index was not read';
  for (const project of may)
    if (project && !(project in p.commits)) projects.push({ project, ...none, doubt: 'failed', why });
  const { at, digest, samples, commits } = p;
  console.log(JSON.stringify({ at, digest, samples, index: all.index, commits, projects }));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 2;
}
