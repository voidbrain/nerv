#!/usr/bin/env node
// Merge each listed PR as soon as every check on it has passed and GitHub says it can merge; stop on the first
// conflict or failing check, so a person (or the agent) looks before anything else happens. What the agent may merge
// on its own is in AGENTS.md ("What the agent does on its own"). Needs a logged-in `gh`.
//
//   node tools/merge-when-green.mjs 12 13 [--every 60]            lands them in trains (below)
//   node tools/merge-when-green.mjs --one 12 13 [--every 60]      lands them one at a time, for exceptions
//
// Trains are built in a worktree of the checkout the lander runs in: run it from a checkout of the repository. Outside
// one (or in a checkout of another GitHub repository) it says so and lands the ready PRs one at a time (B-154).
//
// B-152: trains are the default (parallel-work.md, Landing queue). The paragraphs up to --train N describe the path of
// one PR: --one, and the watch of each train and each train of one. Exit codes there:
// 0: every PR merged (before or during the run). 1: GitHub did not answer ten times in a row. 2: one conflicts with
// the default branch. 3: a check failed. 4: a PR left the merge queue without merging. 5: GitHub refused to update a
// PR that is behind its base (a fork that does not allow edits by maintainers, say). 6: a PR was closed without
// merging (F-120-T01).
// With a merge queue on the base branch (8.7.0) a green PR is queued, without a merge strategy, and counts as merged
// only when GitHub says so; the queue tests it with whatever is ahead of it. Branch deletion is then the
// repository's "Automatically delete head branches" setting.
// Checks that stay pending (or never start) on the same head for ten rounds (rounds, not minutes: ten minutes at the
// default --every 60; a PR in a merge queue is only watched, never checked this way) make it read GitHub's status page
// once per round
// (githubstatus.com, unresolved incidents; F-121-T01): an open incident naming Actions prints "GitHub Actions outage:
// waiting", once per incident; otherwise it says the checks are still pending. It keeps waiting either way and never
// merges on pending.
// Every check counts, not only the required ones: a failing optional check (code scanning, say) still stops it.
// One exception (B-134): when every failing check is a job GitHub cancelled before any runner took it (no step ran, no
// runner named; hosted macOS capacity, say), nothing of the PR ran: its run is rerun once (`gh run rerun --failed`) and
// the wait goes on. The same job cancelled again, a job that ran, a rerun GitHub refuses, or any other failing check
// still stops it (exit 3).
// Without a merge queue, a green PR whose head lacks commits of its base branch (GitHub's compare) is not merged: its
// checks ran against an older base, whatever the branch protection says (B-125). The tool updates the branch from the
// base (GitHub's "update branch": a merge commit, never a force-push) and merges only once the new head's checks pass.
// At most two PRs are in CI at once (B-148): a behind PR is updated only while fewer than two PRs ahead of it in the
// list have running checks (drafts and held PRs do not count), so two warm up and the rest wait their turn instead of
// all queueing CI runs together. A held PR waits as long as those two do: it is never updated while they stay pending
// (their ten-round notice says so).
// The limit is per position: a PR ahead is never held for PRs after it, so for a round or two after a merge (PRs ahead
// reporting mergeable UNKNOWN) more than two can run. A PR whose checks never start holds its place until they do.
//
//   node tools/merge-when-green.mjs --train 5 12 13 14 15 16 17 [--every 60]
//
// --train N (F-136-T02; parallel-work.md, Landing queue, "Merge trains"; N is 5 without the flag, B-152): while a
// listed PR's checks are running it waits, a round at a time (a job cancelled before any runner took it is rerun once,
// as above); then it takes the first N ready PRs of the list (open, not drafts, mergeable, every check passed; the
// others are named and left; it never waits to fill a train) and lands them; ready PRs past N make the next train of
// the same run; a PR pending for ten rounds on one head no longer holds the ready ones back. A failure counts when seen
// twice on the same head. It merges
// each into a worktree made from the base branch with its own merge commit (a PR that conflicts with the train is left
// out and goes back to its owner; a conflict only on the committed ledger is settled by rebuilding it), rebuilds the
// views once (`node tools/work-items.mjs build`, when `workItems` is enabled with committed views), names the train in
// docs/archive/reconciliation-<year>.md under the PR number GitHub will give it (predicted as work:pr does), pushes
// `train/<numbers>` once (one CI run; a second only when someone took that number meanwhile and a follow-up commit
// names the real one), opens one PR naming the members, and watches it as above. Just before the train merges, each
// member must still be open, not a draft, on the head merged into it. Once it merges, each member must read merged on
// GitHub (its head is on the base branch). A failing or conflicting train is closed and split in halves, each landed
// the same way; a train of one is a plain merge of that PR, and one that fails then goes back to its owner. Any other
// failing train is closed and its branch deleted (never a force-push), and GitHub and the remote get the patience of
// the single-PR path. A train branch on the remote that shares a member (left by a killed or failed run, or another
// lander's) stops the run before anything is pushed, and so does a push rejected because one appeared meanwhile (never
// retried): it may be live, and the run deletes only what it created.
// Exit 0: every member landed; 3: a PR went back to its owner (the others landed); 6: a member was closed, made a
// draft or got a new head while its train ran (the train is closed unmerged); 7: GitHub does not mark a member merged;
// 8: a PR was left out for a conflict with the train (the others landed; 3 when another also went back); 9: a train
// branch of another run shares a member (nothing of it deleted); 1, 4 and 5 as above. Once the rest has landed, a
// listed PR that failed a check, conflicts with its base or was closed makes the exit 3, 2 or 6 (B-152).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const at = args.indexOf('--every'),
  every = at >= 0 && Number.isFinite(Number(args[at + 1])) ? Number(args[at + 1]) : 60;
const one = args.includes('--one'),
  trainAt = args.indexOf('--train'),
  trainSize = one ? 0 : trainAt >= 0 ? Number(args[trainAt + 1]) : 5;
let prs = args.filter((a, i) => /^\d+$/.test(a) && !['--every', '--train'].includes(args[i - 1]));
if (!prs.length || (trainAt >= 0 && (one || !(Number.isInteger(trainSize) && trainSize > 0)))) {
  console.error('usage: node tools/merge-when-green.mjs [--train N | --one] <PR number>... [--every seconds]');
  process.exit(64);
}
const parseRepo = (raw) => {
  const m = String(raw || '')
    .trim()
    .match(/github\.com[:/]([^/]+)\/([^/\s]+?)(?:\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
};
const resolveRepo = () => {
  const envRepo = String(process.env.GH_REPO || '').trim();
  if (/^[^/\s]+\/[^/\s]+$/.test(envRepo)) return envRepo;
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const parsed = parseRepo(url);
    if (parsed) return parsed;
  } catch {
    /* not a git checkout or no origin remote */
  }
  try {
    const nwo = execFileSync('gh', ['repo', 'view', '--json', 'nameWithOwner', '-q', '.nameWithOwner'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    if (/^[^/\s]+\/[^/\s]+$/.test(nwo)) return nwo;
  } catch {
    /* ignore */
  }
  return null;
};
const repoSlug = resolveRepo();
// B-154: a train is built in a worktree of the checkout the lander runs in, so it needs a checkout of the repository:
// an origin naming the same owner/name (a local path counts, as in the tests).
const inCheckout = (() => {
  let url;
  try {
    url = execFileSync('git', ['remote', 'get-url', 'origin'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return false; // not a git checkout, or no origin
  }
  if (/^(\/|\.|file:)/.test(url)) return true; // a local repository, as in the tests
  // any remote: compare its last two path parts (owner/name), whatever the host, alias, .git or trailing slash
  const nwo = url
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:]/)
    .slice(-2)
    .join('/');
  return Boolean(repoSlug) && nwo.toLowerCase() === repoSlug.toLowerCase();
})();
const [repoOwner, repoName] = repoSlug ? repoSlug.split('/') : ['{owner}', '{repo}'];
// Run gh outside any local checkout so `gh pr merge` never fast-forwards a local branch
const ghCwd = tmpdir();
const gh = (...a) => {
  const args = repoSlug && a[0] === 'pr' ? [...a, '--repo', repoSlug] : a;
  return execFileSync('gh', args, { cwd: ghCwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
};

/** One check's outcome: 'pass', 'fail' or 'wait', from a check run (status, conclusion) or a commit status (state). */
const outcome = (c) => {
  const v = String(c.conclusion || c.state || '').toUpperCase(),
    done = !c.status || c.status === 'COMPLETED';
  if (!done || ['', 'PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS'].includes(v)) return 'wait';
  return ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(v) ? 'pass' : 'fail';
};

// GitHub can time out for a while: a failed `gh` call waits for the next round; ten in a row give up (exit 1)
// counted per kind of call, so a call that keeps failing is not reset by another that answers
const failures = { view: 0, compare: 0, update: 0 };
// F-121-T01: rounds each PR's checks have been pending, and the incidents and waits already reported
const STATUS_URL =
  process.env.MERGE_WHEN_GREEN_STATUS_URL || 'https://www.githubstatus.com/api/v2/incidents/unresolved.json';
const PENDING_ROUNDS = 10;
const pendingRounds = new Map(),
  reported = new Set();
let roundIncident; // one status read per round, shared by every pending PR (review of #371)
const actionsIncident = () => (roundIncident ??= readIncident());
const readIncident = async () => {
  try {
    const { incidents = [] } = await (await fetch(STATUS_URL, { signal: AbortSignal.timeout(10_000) })).json();
    return incidents.find(
      (i) => /\bactions\b/i.test(i.name ?? '') || (i.components ?? []).some((c) => /^actions$/i.test(c.name ?? '')),
    );
  } catch {
    return undefined; // the status page is advice, never a reason to stop
  }
};
// B-134: the workflow run of a check GitHub cancelled before any runner took it, or null; the job is read from the
// check's details URL (…/actions/runs/<run>/job/<job>).
const unstartedRun = (c) => {
  const m = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(c.detailsUrl ?? '');
  if (String(c.conclusion).toUpperCase() !== 'CANCELLED' || !m) return null;
  try {
    const job = JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/actions/jobs/${m[2]}`));
    return !job.runner_name && !(job.steps ?? []).length ? m[1] : null;
  } catch {
    return null; // unreadable: a failure like any other
  }
};
const rerun = new Map(); // `${pr}\0${check name}` rerun once already → the cancelled job's details URL
const failedAt = new Map(),
  updatedFrom = new Map(),
  waitedOn = new Map();
const heldBack = new Set(); // PRs told once that they wait for a CI slot (B-148)
const queued = new Set(),
  leftQueue = new Set();
// a train's watch: its members' PR numbers and the heads merged into it (set by --train; review of #453)
const trainHeads = Object.entries(JSON.parse(process.env.MERGE_WHEN_GREEN_TRAIN || '{}'));
const queueQuery =
  'query($owner:String!,$repo:String!,$n:Int!){repository(owner:$owner,name:$repo){pullRequest(number:$n){isMergeQueueEnabled isInMergeQueue}}}';
/** Whether the PR's base branch has a merge queue and whether the PR is in it; throws when GitHub does not answer. */
const queueOf = (pr) => {
  const q = JSON.parse(
    gh(
      'api',
      'graphql',
      '-f',
      `query=${queueQuery}`,
      '-F',
      `owner=${repoOwner}`,
      '-F',
      `repo=${repoName}`,
      '-F',
      `n=${pr}`,
    ),
  )?.data?.repository?.pullRequest;
  if (typeof q?.isMergeQueueEnabled !== 'boolean') throw Error('no merge queue answer');
  return q;
};
/** How many commits of the base branch the inspected head lacks; throws when GitHub does not answer. */
const behindBy = (base, head) => {
  const n = JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/compare/${base}...${head}`))?.behind_by;
  if (!Number.isInteger(n)) throw Error('no compare answer');
  return n;
};
/** A failed `gh` call: waits for the next round; the tenth of a kind in a row gives up (exit 1). */
const ghFailed = (pr, e, kind) => {
  if (++failures[kind] < 10) return;
  console.error(`#${pr}: gh failed ${failures[kind]} times in a row: ${String(e.stderr || e.message).trim()}`);
  process.exit(1);
};
// F-136-T02: --train N. The watch of one PR is this tool run on that PR alone, so a train lands exactly as a PR does;
// the watch of a train is given its members' heads, checked again just before it merges (review of #453).
const watch = (pr, heads) =>
  spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--one', String(pr), '--every', String(every)], {
    stdio: 'inherit',
    env: heads ? { ...process.env, MERGE_WHEN_GREEN_TRAIN: JSON.stringify(heads) } : process.env,
  }).status;
const run = (cwd, cmd, ...a) =>
  execFileSync(cmd, a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = () => new Promise((r) => setTimeout(r, every * 1000));
/** A train's call to GitHub or the remote, as patient as the single-PR path: a failure waits a round, the tenth in a
 *  row gives up (exit 1; the train is closed). */
const patient = async (what, call) => {
  for (let n = 1; ; n++)
    try {
      return call();
    } catch (e) {
      if (e.leftover) throw e; // a rejected push is never retried
      if (n >= 10) throw Error(`${what} failed 10 times in a row: ${String(e.stderr || e.message).trim()}`);
      await sleep();
    }
};
const NEWEST = 'first:1,orderBy:{field:CREATED_AT,direction:DESC}';
const numberQuery = `query($o:String!,$n:String!){repository(owner:$o,name:$n){issues(${NEWEST}){nodes{number}} pullRequests(${NEWEST}){nodes{number}} discussions(${NEWEST}){nodes{number}}}}`;
/** The number GitHub gives the next issue or PR, predicted as work:pr does (work-items.mjs, nextNumber). */
const nextNumber = () => {
  const r = JSON.parse(
    gh('api', 'graphql', '-f', `query=${numberQuery}`, '-f', `o=${repoOwner}`, '-f', `n=${repoName}`),
  )?.data?.repository;
  if (!r) throw Error('no repository answer');
  return Math.max(...['issues', 'pullRequests', 'discussions'].map((k) => r[k]?.nodes?.[0]?.number ?? 0)) + 1;
};
/** The train branches on the remote that share a member with `numbers` (an open train PR always has its branch). */
const leftovers = async (numbers) =>
  (await patient('git ls-remote', () => run('.', 'git', 'ls-remote', '--heads', 'origin', 'refs/heads/train/*')))
    .split('\n')
    .map((line) => line.split('refs/heads/')[1])
    .filter(
      (b) =>
        b &&
        b
          .slice('train/'.length)
          .split('-')
          .some((n) => numbers.includes(n)),
    );
const leftoverSaid = (b) =>
  `${b} is left from an earlier run (or another lander is landing it); nothing done. With no lander running, ` +
  `remove it (gh pr close ${b} --delete-branch, or git push origin --delete ${b} when no PR is open) and run again`;
/** Pushes the train; a rejected push means another run's branch is there: never retried, never deleted (exit 9). */
const pushTrain = (git, branch) => {
  try {
    git('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
  } catch (e) {
    if (/\[rejected\]/.test(String(e.stderr))) throw Object.assign(Error(leftoverSaid(branch)), { leftover: true });
    throw e;
  }
};
/** Closes a train's PR and deletes its branch (a deletion, never a force-push), so no failed train stays behind. */
const dropTrain = async ({ branch, train }) => {
  const view = () => JSON.parse(gh('pr', 'view', String(train), '--json', 'state')).state;
  if (train && (await patient(`#${train}: gh pr view`, view)) === 'OPEN')
    await patient(`#${train}: gh pr close`, () => gh('pr', 'close', String(train), '--delete-branch'));
  const ref = `refs/heads/${branch}`;
  if (branch && (await patient('git ls-remote', () => run('.', 'git', 'ls-remote', '--heads', 'origin', ref))))
    await patient(`git push --delete ${branch}`, () => run('.', 'git', 'push', '-q', 'origin', '--delete', branch));
};
const committedViews = () => {
  try {
    const w = JSON.parse(readFileSync('.harness.json', 'utf8')).workItems;
    return Boolean(w?.enabled) && (w.views ?? 'committed') === 'committed';
  } catch {
    return false; // no settings: no views to rebuild
  }
};
/**
 * Merges the members into a worktree from the base branch, names the train in the reconciliation log, pushes it once
 * and opens the train PR; fills `t` as it goes (members merged and left out, branch, train number), so a failure can
 * drop what exists.
 */
const buildTrain = async (members, t) => {
  const base = members[0].baseRefName,
    views = committedViews(),
    dir = mkdtempSync(join(tmpdir(), 'merge-train-'));
  await patient('git fetch', () =>
    run('.', 'git', 'fetch', '-q', 'origin', base, ...members.map((m) => `pull/${m.n}/head`)),
  );
  run('.', 'git', 'worktree', 'add', '-q', '--detach', dir, `origin/${base}`);
  try {
    const git = (...a) => run(dir, 'git', ...a);
    for (const m of members) {
      try {
        git('merge', '--no-ff', '-q', '-m', `Merge PR #${m.n} (merge train)`, m.headRefOid);
        t.members.push(m);
        continue;
      } catch {
        /* a conflict: settled below when it is only the ledger */
      }
      const conflicted = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
      if (views && conflicted.length && conflicted.every((f) => f === 'docs/BACKLOG.md')) {
        git('checkout', '--ours', 'docs/BACKLOG.md'); // rebuilt from every member's sources below
        git('add', 'docs/BACKLOG.md');
        git('commit', '-q', '--no-edit');
        t.members.push(m);
      } else {
        git('merge', '--abort');
        t.leftOut.push(m);
        console.log(`#${m.n}: conflicts with the train (${conflicted.join(', ')}); left out, back to its owner`);
      }
    }
    if (t.members.length < 2) return;
    if (views) {
      run(dir, process.execPath, 'tools/work-items.mjs', 'build');
      if (git('status', '--porcelain')) {
        git('add', '-A');
        git('commit', '-q', '-m', 'Regenerate the views (merge train)');
      }
    }
    const branch = `train/${t.members.map((m) => m.n).join('-')}`,
      list = t.members.map((m) => `#${m.n}`).join(', ');
    const date = new Date().toISOString().slice(0, 10),
      logFile = `docs/archive/reconciliation-${date.slice(0, 4)}.md`;
    mkdirSync(join(dir, 'docs/archive'), { recursive: true });
    const log = join(dir, logFile);
    const before = existsSync(log) ? readFileSync(log, 'utf8') : `# Reconciliation log ${date.slice(0, 4)}\n`;
    const name = (train) => {
      writeFileSync(
        log,
        `${before.trimEnd()}\n\n## ${date} — merge train #${train}\n\nMerge train #${train}: ${list}, merged together from ${base} and tested by one CI run; each PR keeps its own merge commit and its own record names.\n`,
      );
      git('add', logFile);
    };
    // review of #453: the first push already names the train (CI wants the PR named on its branch), so one train is
    // one CI run; the number is predicted as work:pr does
    const predicted = await patient('gh api graphql (next number)', nextNumber);
    name(predicted);
    git('commit', '-q', '-m', `Name merge train #${predicted} in the reconciliation log`);
    await patient(`git push ${branch}`, () => pushTrain(git, branch));
    t.branch = branch; // only now is the branch this run's to delete (review of #453)
    const url = await patient('gh pr create', () =>
      gh(
        'pr',
        'create',
        '--base',
        base,
        '--head',
        branch,
        '--title',
        `Merge train: ${list}`,
        '--body',
        `Merge train (merge-when-green --train): each PR merged from ${base} with its own merge commit, tested together by one CI run. ${logFile} names it.\n\n${t.members.map((m) => `- #${m.n} ${m.title}`).join('\n')}\n`,
      ),
    );
    t.train = Number(/\/pull\/(\d+)/.exec(url)[1]);
    if (t.train !== predicted) {
      // someone took the number meanwhile: name the real one, at the cost of a second CI run
      name(t.train);
      git('commit', '-q', '-m', `The merge train is #${t.train}, not #${predicted}`);
      await patient(`git push ${branch}`, () => pushTrain(git, branch));
      console.log(`train #${t.train}: #${predicted} was taken meanwhile; a follow-up commit names #${t.train}`);
    }
  } finally {
    run('.', 'git', 'worktree', 'remove', '--force', dir);
  }
};
/** Lands the members as one train, splitting a failing one in halves; returns the exit code. */
const landTrain = async (members) => {
  if (members.length === 1) {
    const code = watch(members[0].n);
    if (code !== 2 && code !== 3) return code;
    console.log(`#${members[0].n}: broke the train; back to its owner`);
    return 3;
  }
  const t = { members: [], leftOut: [] };
  const landed = async () => {
    try {
      await buildTrain(members, t);
    } catch (e) {
      console.log(String(e.stderr || e.message).trim());
      if (e.leftover) return 9; // another run's branch: nothing of it is deleted
      await dropTrain(t);
      return 1;
    }
    if (!t.train) return t.members.length ? landTrain(t.members) : 0;
    const code = watch(t.train, Object.fromEntries(t.members.map((m) => [m.n, m.headRefOid])));
    if (code === 0) {
      for (const m of t.members)
        for (let round = 1; ; round++) {
          const view = () => JSON.parse(gh('pr', 'view', String(m.n), '--json', 'state')).state;
          if ((await patient(`#${m.n}: gh pr view`, view)) === 'MERGED') {
            console.log(`#${m.n}: merged (train #${t.train})`);
            break;
          }
          if (round >= 10) {
            console.log(`#${m.n}: in ${m.baseRefName} through train #${t.train}, but GitHub does not mark it merged`);
            return 7;
          }
          await sleep();
        }
      return 0;
    }
    const half = Math.ceil(t.members.length / 2),
      halves = [t.members.slice(0, half), t.members.slice(half)];
    const split = code === 2 || code === 3;
    if (split)
      console.log(
        `train #${t.train} failed; splitting it: ${halves.map((h) => h.map((m) => `#${m.n}`).join(', ')).join(' | ')}`,
      );
    // review of #453: every failing train is closed and its branch deleted, not only a split one
    await dropTrain(t);
    if (!split) {
      console.log(`train #${t.train}: closed unmerged, its branch deleted`);
      return code;
    }
    const first = await landTrain(halves[0]);
    if (![0, 3, 8].includes(first)) return first;
    const second = await landTrain(halves[1]);
    return !second || (first === 3 && second === 8) ? first : second;
  };
  // review of #453: a PR left out for a conflict went back to its owner: exit 8 once the rest has landed
  const code = await landed();
  return code === 0 && t.leftOut.length ? 8 : code;
};
if (trainSize) {
  try {
    const said = new Set(); // B-152: a line said once per run, not once per round
    const say = (line) => said.has(line) || (said.add(line), console.log(line));
    let code = 0;
    /** Keeps the exit of the first PR that went back; a 3 beats an 8, as in landTrain (review of #455). */
    const back = (c) => {
      if (!code || (code === 8 && c === 3)) code = c;
    };
    for (;;) {
      const ready = [],
        later = [],
        running = [];
      let overdue = false; // a PR pending for PENDING_ROUNDS on one head: the ready ones land without it
      for (const n of prs) {
        const p = JSON.parse(
          await patient(`#${n}: gh pr view`, () =>
            gh('pr', 'view', n, '--json', 'state,isDraft,mergeable,headRefOid,baseRefName,title,statusCheckRollup'),
          ),
        );
        if (p.state === 'MERGED') {
          say(`#${n}: merged`);
          continue;
        }
        const checks = p.statusCheckRollup ?? [];
        const failing = checks.filter((c) => outcome(c) === 'fail');
        const key = (c) => `${n}\0${c.name || c.context}`;
        // just after a rerun GitHub can still show the job it replaced: wait for the new one
        const replaced = failing.length && failing.every((c) => c.detailsUrl && rerun.get(key(c)) === c.detailsUrl);
        let why =
          p.state !== 'OPEN'
            ? p.state.toLowerCase()
            : p.isDraft
              ? 'draft'
              : p.mergeable === 'CONFLICTING'
                ? 'conflicts with its base'
                : '';
        if (!why && failing.length && !replaced) {
          // a failure counts when seen twice on the same head, as on the path of one PR (review of #455)
          if (failedAt.get(n) !== p.headRefOid) {
            failedAt.set(n, p.headRefOid);
            running.push(n);
            continue;
          }
          // B-134: jobs cancelled before any runner took them are rerun once and waited for
          const runs = failing.map((c) => (rerun.has(key(c)) ? null : unstartedRun(c)));
          if (runs.every(Boolean)) {
            try {
              for (const r of new Set(runs)) {
                gh('run', 'rerun', r, '--failed', ...(repoSlug ? ['--repo', repoSlug] : []));
                failing.forEach((c, k) => {
                  if (runs[k] !== r) return;
                  rerun.set(key(c), c.detailsUrl);
                  console.log(
                    `#${n}: ${c.name || c.context} was cancelled before any runner took it; rerunning it once`,
                  );
                });
              }
              failedAt.delete(n);
              running.push(n);
              continue;
            } catch (e) {
              // a refused rerun: the PR failed, saying why (review of #455)
              why = `a check failed; GitHub refused the rerun: ${String(e.stderr || e.message)
                .trim()
                .split('\n')
                .pop()}`;
            }
          }
          why ||= 'a check failed';
        }
        if (!why && (!checks.length || checks.some((c) => outcome(c) !== 'pass') || p.mergeable !== 'MERGEABLE')) {
          // B-152: a PR whose checks run is waited for, so the train takes it once they pass; counted per head
          const last = pendingRounds.get(n);
          const rounds = (last?.head === p.headRefOid ? last.rounds : 0) + 1;
          pendingRounds.set(n, { head: p.headRefOid, rounds });
          say(`#${n}: checks running; waiting`);
          if (rounds >= PENDING_ROUNDS) {
            overdue = true;
            say(`#${n}: checks pending for ${PENDING_ROUNDS} rounds; the ready PRs land without it`);
          }
          running.push(n);
          continue;
        }
        if (!why && ready.length && p.baseRefName !== ready[0].baseRefName)
          why = `based on ${p.baseRefName}, not ${ready[0].baseRefName}`;
        if (why) {
          say(`#${n}: not ready (${why})`);
          if (why === 'closed') back(6);
          else if (why === 'conflicts with its base') back(2);
          else if (why.startsWith('a check failed')) back(3);
        } else if (ready.length >= trainSize) {
          say(`#${n}: ready; left for the next train`);
          later.push(n);
        } else ready.push({ ...p, n });
      }
      const rest = prs.filter((n) => running.includes(n) || later.includes(n));
      if (running.length && !(overdue && ready.length)) {
        prs = [...rest, ...ready.map((p) => p.n)].sort((a, b) => prs.indexOf(a) - prs.indexOf(b));
        await sleep();
        continue;
      }
      if (!ready.length) {
        say('no PR is ready; nothing to land');
        process.exit(code);
      }
      // review of #453: a train branch left by a killed or failed run stops the run before anything is pushed. Stopping
      // is safer than closing it: it may be another lander's live train, and the run deletes only what it created.
      // B-154: outside a checkout of the repository the ready PRs land one at a time (a train of one each)
      if (!inCheckout) say(`not in a checkout of ${repoSlug ?? 'the repository'}: landing the ready PRs one at a time`);
      const trains = inCheckout ? [ready] : ready.map((p) => [p]);
      for (const [k, members] of trains.entries()) {
        // review of #458: in a checkout every train, one PR included, stops on a leftover train branch that shares a
        // member (it may be another lander's live train); outside one there is no checkout to look from, as with --one
        const stale = inCheckout ? await leftovers(members.map((p) => p.n)) : [];
        for (const b of stale) console.log(leftoverSaid(b));
        if (stale.length) process.exit(9);
        const landed = await landTrain(members);
        if (![0, 3, 8].includes(landed)) {
          const left = [
            ...trains
              .slice(k + 1)
              .flat()
              .map((p) => p.n),
            ...rest,
          ];
          if (left.length) console.log(`not looked at: ${left.map((n) => `#${n}`).join(', ')}`);
          process.exit(landed);
        }
        if (landed) back(landed);
      }
      if (!rest.length) process.exit(code);
      prs = rest;
    }
  } catch (e) {
    console.log(e.message); // a call that kept failing, or a train that could not be dropped: a message, not a stack
    process.exit(1);
  }
}
for (;;) {
  const left = [];
  const inCI = []; // B-148: PRs ahead of the current one this round whose checks are running (not drafts, not held)
  /** Keeps the PR for the next round; `ci`: its checks are running, so it takes one of the two CI places. */
  const wait = (pr, ci) => {
    left.push(pr);
    if (ci) inCI.push(pr);
  };
  for (const pr of prs) {
    let p, q;
    try {
      p = JSON.parse(
        gh('pr', 'view', pr, '--json', 'state,mergeable,isDraft,headRefOid,baseRefName,statusCheckRollup'),
      );
      if (p.state === 'OPEN') q = queueOf(pr);
      failures.view = 0;
    } catch (e) {
      ghFailed(pr, e, 'view');
      wait(pr, false);
      continue;
    }
    if (p.state === 'MERGED') {
      console.log(`#${pr}: merged`);
      continue;
    }
    if (p.state !== 'OPEN') {
      // F-120-T01: closed without merging: someone decided against it, so the run stops and says so
      const rest = prs.slice(prs.indexOf(pr) + 1).filter((n) => !left.includes(n));
      console.log(
        `#${pr}: closed without merging${rest.length ? `; not looked at: ${rest.map((n) => `#${n}`).join(', ')}` : ''}`,
      );
      process.exit(6);
    }
    // a PR already in the queue (queued by an earlier run or a person) is only watched, never queued again
    if (q.isInMergeQueue) queued.add(pr);
    if (queued.has(pr)) {
      // outside the queue counts when seen twice in a row: just after queuing, GitHub can still report it outside
      if (q.isInMergeQueue) leftQueue.delete(pr);
      else if (leftQueue.has(pr)) {
        console.log(`#${pr}: left the merge queue without merging (its merge-group checks failed, or it was removed)`);
        process.exit(4);
      } else leftQueue.add(pr);
      wait(pr, true);
      continue;
    }
    const checks = p.statusCheckRollup ?? [];
    const failed = checks.filter((c) => outcome(c) === 'fail').map((c) => c.name || c.context);
    // a failure counts when seen twice on the same commit: just after a push, GitHub can still report the last run
    if (failed.length && failedAt.get(pr) === p.headRefOid) {
      const failing = checks.filter((c) => outcome(c) === 'fail');
      // just after a rerun GitHub can still show the job it replaced: wait for the new one (review of #386)
      if (failing.every((c) => c.detailsUrl && rerun.get(`${pr}\0${failed[failing.indexOf(c)]}`) === c.detailsUrl)) {
        wait(pr, true);
        continue;
      }
      const runs = failed.map((name, i) => (rerun.has(`${pr}\0${name}`) ? null : unstartedRun(failing[i])));
      if (runs.every(Boolean)) {
        try {
          for (const run of new Set(runs))
            gh('run', 'rerun', run, '--failed', ...(repoSlug ? ['--repo', repoSlug] : []));
        } catch (e) {
          // a refused rerun (the run still in progress, a network error) stops, saying so (review of #386)
          const why = String(e.stderr || e.message)
            .trim()
            .split('\n')
            .pop();
          console.log(`#${pr}: failed: ${failed.join(', ')} (GitHub refused the rerun: ${why})`);
          process.exit(3);
        }
        failed.forEach((name, i) => {
          rerun.set(`${pr}\0${name}`, failing[i].detailsUrl);
          console.log(`#${pr}: ${name} was cancelled before any runner took it; rerunning it once`);
        });
        failedAt.delete(pr);
        wait(pr, true);
        continue;
      }
      const named = failed.map((name) =>
        rerun.has(`${pr}\0${name}`) ? `${name} (cancelled again after one rerun)` : name,
      );
      console.log(`#${pr}: failed: ${named.join(', ')}`);
      process.exit(3);
    }
    if (failed.length) {
      failedAt.set(pr, p.headRefOid);
      wait(pr, false);
      continue;
    }
    failedAt.delete(pr);
    const pending = !checks.length || checks.some((c) => outcome(c) !== 'pass');
    // counted per head: a push restarts the checks, so it restarts the count (review of #371)
    const last = pendingRounds.get(pr);
    const rounds = pending ? (last?.head === p.headRefOid ? last.rounds : 0) + 1 : 0;
    pendingRounds.set(pr, { head: p.headRefOid, rounds });
    if (rounds >= PENDING_ROUNDS) {
      const incident = await actionsIncident();
      if (incident && !reported.has(`${pr}\0${incident.name}`)) {
        reported.add(`${pr}\0${incident.name}`);
        console.log(`#${pr}: GitHub Actions outage: waiting (${incident.name})`);
      } else if (!incident && rounds === PENDING_ROUNDS)
        console.log(`#${pr}: checks pending for ${PENDING_ROUNDS} rounds; GitHub reports no Actions incident; waiting`);
    }
    if (p.mergeable === 'CONFLICTING') {
      console.log(`#${pr}: conflicts with the default branch`);
      process.exit(2);
    }
    if (!p.isDraft && p.mergeable === 'MERGEABLE' && checks.length && checks.every((c) => outcome(c) === 'pass')) {
      // a merge queue tests the PR with what is ahead of it; otherwise green checks count only on an up-to-date head
      if (!q.isMergeQueueEnabled) {
        // just after an update GitHub can still report the old head: wait for the new one
        if (updatedFrom.get(pr) === p.headRefOid) {
          const n = (waitedOn.get(pr) ?? 0) + 1;
          waitedOn.set(pr, n);
          // ten rounds without a new head: the update did not happen; ask again (a refusal then stops the run)
          if (n >= 10) {
            console.log(`#${pr}: the head has not moved after the update; updating again`);
            updatedFrom.delete(pr);
            waitedOn.delete(pr);
          }
          wait(pr, true);
          continue;
        }
        updatedFrom.delete(pr);
        waitedOn.delete(pr);
        let behind;
        try {
          behind = behindBy(p.baseRefName, p.headRefOid);
          failures.compare = 0;
        } catch (e) {
          ghFailed(pr, e, 'compare');
          wait(pr, false);
          continue;
        }
        // B-148: at most two PRs in CI (parallel-work.md, Landing queue): a PR behind its base is updated only while
        // fewer than two PRs ahead of it this round have running checks (drafts and held PRs do not count)
        if (behind > 0 && inCI.length >= 2) {
          if (!heldBack.has(pr))
            console.log(`#${pr}: ${inCI.map((n) => `#${n}`).join(' and ')} are in CI; waiting before updating it`);
          heldBack.add(pr);
          wait(pr, false);
          continue;
        }
        if (behind > 0) {
          try {
            gh(
              'api',
              '-X',
              'PUT',
              `repos/${repoOwner}/${repoName}/pulls/${pr}/update-branch`,
              '-f',
              `expected_head_sha=${p.headRefOid}`,
            );
            updatedFrom.set(pr, p.headRefOid);
            heldBack.delete(pr);
            failures.update = 0;
            console.log(
              `#${pr}: ${behind} commit${behind === 1 ? '' : 's'} behind ${p.baseRefName}; updated the branch, waiting for its checks`,
            );
          } catch (e) {
            const why = String(e.stderr || e.message).trim();
            if (/HTTP 4(0[0-9]|2[0-9])\b/.test(why) && !/HTTP 429\b/.test(why)) {
              console.log(`#${pr}: behind ${p.baseRefName} and GitHub refused to update it: ${why}`);
              process.exit(5);
            }
            ghFailed(pr, e, 'update');
          }
          wait(pr, updatedFrom.get(pr) === p.headRefOid);
          continue;
        }
      }
      // review of #453: a train merges only while each member is open, not a draft, on the head merged into it
      if (trainHeads.length) {
        let changed;
        try {
          changed = trainHeads
            .map(([n, head]) => {
              const m = JSON.parse(gh('pr', 'view', n, '--json', 'state,isDraft,headRefOid'));
              if (m.state !== 'OPEN') return `#${n}: ${m.state.toLowerCase()} during train #${pr}`;
              if (m.isDraft) return `#${n}: made a draft during train #${pr}`;
              return m.headRefOid !== head ? `#${n}: a new head was pushed during train #${pr}` : '';
            })
            .filter(Boolean);
          failures.view = 0;
        } catch (e) {
          ghFailed(pr, e, 'view');
          wait(pr, false);
          continue;
        }
        if (changed.length) {
          console.log(`${changed.join('; ')}; not merging it`);
          process.exit(6);
        }
      }
      try {
        if (q.isMergeQueueEnabled) {
          gh('pr', 'merge', pr, '--match-head-commit', p.headRefOid);
          queued.add(pr);
          console.log(`#${pr}: queued`);
          wait(pr, true);
          continue;
        }
        gh('pr', 'merge', pr, '--merge', '--delete-branch', '--match-head-commit', p.headRefOid);
        console.log(`#${pr}: merged`);
        continue;
      } catch {
        /* not yet: retry */
      }
    }
    wait(pr, pending && !p.isDraft);
  }
  prs = left;
  roundIncident = undefined;
  if (!prs.length) break;
  await new Promise((r) => setTimeout(r, every * 1000));
}
console.log('all done');
