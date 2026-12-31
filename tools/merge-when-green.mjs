#!/usr/bin/env node
// Merge each listed PR as soon as every check on it has passed and GitHub says it can merge; stop on the first
// conflict or failing check, so a person (or the agent) looks before anything else happens. What the agent may merge
// on its own is in AGENTS.md ("What the agent does on its own"). Needs a logged-in `gh`.
//
//   node tools/merge-when-green.mjs 12 13 [--every 60]            lands them in trains (below)
//   node tools/merge-when-green.mjs --one 12 13 [--every 60]      lands them one at a time, for exceptions
//   node tools/merge-when-green.mjs --no-join 12 13 [--every 60]  trains of the listed PRs only: no other PR joins (B-199)
//
// With .harness.json `landing.waitService` set (F-160-T01), the lander waits between rounds on a local service's PR
// events instead of sleeping --every seconds, and polls when the service does not answer. With `landing.mergeCheck` set
// (F-173-T31), it asks that local service of every PR just before it merges it: a no, or no answer, keeps the PR out (exit
// 6) and the others land. Both: landing-service.mjs.
//
// Trains are built in a worktree of the checkout the lander runs in: run it from a checkout of the repository. Outside
// one (or in a checkout of another GitHub repository) it says so and lands the ready PRs one at a time (B-154).
//
// B-152: trains are the default (parallel-work.md, Landing queue). The paragraphs up to --train N describe the path of
// one PR: --one, and the watch of each train and each train of one. Exit codes there:
// 0: every PR merged (before or during the run). 1: GitHub did not answer ten times in a row. 2: one conflicts with
// the default branch (still, when read three times: B-180). 3: a check failed. 4: a PR left the merge queue without merging. 5: GitHub refused to update a
// PR that is behind its base (a fork that does not allow edits by maintainers, say). 6: a PR was closed without
// merging (F-120-T01).
// With a merge queue on the base branch (8.7.0) a green PR is queued, without a merge strategy, and counts as merged
// only when GitHub says so; the queue tests it with whatever is ahead of it. Branch deletion is then the
// repository's "Automatically delete head branches" setting. landing.mergeCheck is asked again each round while a PR
// waits in the queue; a no takes it out of the queue (exit 6), saying why (F-173-T42).
// Checks that stay pending (or never start) on the same head for ten rounds (rounds, not minutes: ten minutes at the
// default --every 60; a PR in a merge queue is only watched, never checked this way) make it read GitHub's status page
// once per round
// (githubstatus.com, unresolved incidents; F-121-T01): an open incident naming Actions prints "GitHub Actions outage:
// waiting", once per incident; otherwise it says the checks are still pending. It keeps waiting either way and never
// merges on pending.
// Every check counts, not only the required ones: a failing optional check (code scanning, say) still stops it.
// One exception (B-134): when every failing check is a job GitHub cancelled before any runner took it (no step ran, no
// runner named; hosted macOS capacity, say), nothing of the PR ran: its run is rerun once (`gh run rerun --failed`) and
// the wait goes on. A gate job of the same run named in .harness.json `lander.gateJobs` (it needs the others and runs
// with always()) that started only after every other job of its run ended, with one failed step, counts with it
// (B-191); a job that needs that gate in the workflow file (`needs:`, read at the run's head; unreadable: none) is left
// out of "every other job", and when it failed too it is rerun with it (B-192). The same job cancelled again, a run already rerun (attempt 2 or later), a job that ran, a rerun GitHub
// refuses, or any other failing check still stops it (exit 3).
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
// views once (`node tools/work-items.mjs build`, when `workItems` is enabled with committed views) and the archive
// recap (`node tools/archive-recap.mjs`, when the project has it; B-177), names the train in the
// history of each step whose prs name a member (F-155-T03), and in docs/archive/reconciliation-<year>.md for a member no
// step names and in a project on a Harness before 14.13.0, under the PR number GitHub will give it (predicted as work:pr does), pushes
// `train/<numbers>` once (one CI run; a second only when someone took that number meanwhile and a follow-up commit
// names the real one), opens one PR naming the members, and watches it as above. Just before the train merges, each
// member must still be open, not a draft, on the head merged into it. Once it merges, each member must read merged on
// GitHub (its head is on the base branch). A failing or conflicting train is closed and split in halves, each landed
// the same way; a train of one is a plain merge of that PR (B-206 below: not always), and one that fails then goes back to its owner. Any other
// failing train is closed and its branch deleted (never a force-push), and GitHub and the remote get the patience of
// the single-PR path. A train branch on the remote that shares a member (left by a killed or failed run, or another
// lander's) stops the run before anything is pushed, and so does a push rejected because one appeared meanwhile (never
// retried): it may be live, and the run deletes only what it created.
// Exit 0: every member landed; 3: a PR went back to its owner (the others landed); 6: a member was closed, made a
// draft or got a new head while its train ran (the train is closed unmerged); 7: GitHub does not mark a member merged;
// 8: a PR was left out for a conflict with the train (the others landed; 3 when another also went back); 9: a train
// branch of another run shares a member (nothing of it deleted); 1, 4 and 5 as above. Once the rest has landed, a
// listed PR that failed a check, conflicts with its base or was closed makes the exit 3, 2 or 6 (B-152).
//
//   node tools/merge-when-green.mjs 12 13 --expect 12=<sha> [--expect 13=<sha>]
//
// F-141-T01: one landing queue per repository. Every lander takes one lock per repository for the user
// (merge-when-green/<owner>@<repo>.lock under $XDG_CACHE_HOME, or ~/.cache; review of #471: and first the older name
// <owner>-<repo>.lock, which landers of older releases take, until the next major release), whatever clone, worktree
// or folder it runs in; a lander started while another runs for the same repository (under either name) lands nothing:
// it names the running lander's PID, PRs and lock file and exits 10 (give it the PRs once it ends, or start one lander
// with all of them). The lock is linked into place whole; one that cannot be read is never taken over. One whose PID
// ended or no longer runs merge-when-green is moved away, and only the lander that moved it takes over. A lander
// removes the lock at exit only while it is its own. The watches a lander starts are its own; SIGINT or SIGTERM goes
// to the running watch, and the lander exits (130, 143) once it ends. --expect <pr>=<sha> (a full SHA, the PR in the
// list): that PR merges only on that head, or on GitHub's update-branch merge of it that this run asked for (committer
// web-flow, first parent that head, second the base head this run compared with); any other head stops it with exit 6
// (--one), or leaves it out of the train and makes the exit 6.
//
// F-141-T02: a train of one lands alone only when no other PR of the repository is ready or running its checks: before
// it lands, the lander lists the open PRs, and each ready or running one (not a draft, a train, conflicting, failing,
// on another base or with no checks) joins the run, named, pinned to the head it joined with. B-199: a PR from a fork
// (cross-repository) never joins, and --no-join turns joining off. Review of #471: a joined
// PR is left to its owner once pending for ten rounds, or once the listed PRs are settled (then the lander exits); one
// whose own watch ends with exit 4, 5 or 6 (F-141-T04, F-141-T05), one closed, made a draft or given a new head while
// its train runs in a checkout (the train is then built again without it, F-141-T05), or one
// that fails, conflicts, gets a new head or breaks a train is named, never the exit. F-141-T03: --expect is checked
// before any wait for checks; only a watch whose MERGE_WHEN_GREEN_PARENT names its parent process, which holds the
// lock, skips the lock; when ps fails the lock is held; a lock folder that cannot be made, or a filesystem without hard
// links, is said plainly (exit 10).
//
// F-159-T01: in a checkout, each round's ready PRs are split by kind before trains are built: records-only PRs (every
// changed path matches RECORDS_ONLY; a rename counts its old and new path) land as their own train first, then
// the code PRs as theirs, never mixed: a records PR never waits for or fails with a code train. A PR whose changed files
// cannot be read counts as code. F-173-T45: what landing-service.mjs lists joins before its own checks have passed.
//
// F-162-T01: --wait queues behind a running lander instead of exiting 10: while a live lander holds the repository's
// lock (either name) it prints that it waits and looks again every --every seconds, takes the lock once it is free or
// stale as above, then lands its own PRs. Of two waiting landers one takes it: the link into place decides under each
// of the two names, and a lander that finds the other name held lets go of the one it took before it waits. It never
// joins the running lander's train. A failing git fetch of a train waits a round and is retried, ten times at most
// (patient), so no one fetches by hand first. F-162-T02: with an unknown repository, which has one lock name only,
// --wait is refused (exit 64). There is no order among waiters and no time limit: every ten rounds a waiter names the
// holder and how long it has waited, so a holder that hangs is seen.
//
// B-206: where the verification planner selects tests by group (.harness.json `verification.enabled`, at any level but
// "records"), a green PR may have run only a selection, and the full suite is the train's. A PR landing alone then
// merges directly only when the job named in `verification.fullJob` succeeded on its head, or when it is records-only
// (RECORDS_ONLY). Any other lands through a train of its own (train/<number>), whose run is full; so does one behind its
// base, whose run after an update could be a selection. Settings are read from the base branch, so a PR cannot change
// its own rule; the full job counts only in the planner's workflow (`verification.workflow`). What cannot be read counts
// as a selection. Where no train can be built (--one, outside a checkout) the PR is not merged: the lander stops and
// names the PRs not landed (exit 11). With a merge queue, the queue's run decides.
// A PR from a fork is never put on a train branch, alone or with others, listed by hand or not: it lands alone on its own
// checks, or not at all when it needs a full run (exit 11).
//
// B-208: every word is checked before the lock is taken and before GitHub is asked anything: an unknown option (named
// with the nearest known one), an option without its value or with a wrong one, and a word that is not a PR number are
// refused with the usage line (exit 64).
//
// B-209: a merged PR's worktree is removed only while no process uses it (its working folder or an open file), by the
// sweep's own test (worktree-sweep.mjs beside this file, processUsing). One in use is kept and named, and so is one
// when that cannot be told: no process list, no sweep in the project, or an older one.
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECORDS_ONLY,
  joiner,
  landingServices,
  mergeQueue,
  nextTrain,
  recordsReader,
  settingsOn,
  uncheckedProblem,
} from './landing-service.mjs';

const args = process.argv.slice(2);
// B-208: the options, each with what its value must look like (none: it takes no value)
const OPTIONS = new Map([
  ['--every', [/^\d+(\.\d+)?$/, 'a number of seconds']],
  ['--train', [/^[1-9]\d*$/, 'a number of PRs']],
  ['--expect', [/^\d+=[0-9a-f]{40}$/, '<PR>=<full SHA>']],
  ['--one', null],
  ['--no-join', null],
  ['--wait', null],
]);
/** How many letters to add, drop or change to turn one word into the other. */
const distance = (a, b) => {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++)
    row = row.reduce((next, up, j) => {
      next.push(j ? Math.min(up + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) : i);
      return next;
    }, []);
  return row[b.length];
};
const wrongWord = () => {
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (OPTIONS.has(word)) {
      const [form, what] = OPTIONS.get(word) ?? [];
      if (form && !form.test(args[++i] ?? ''))
        return `${word} needs ${what}; ${i < args.length ? `not ${args[i]}` : 'nothing follows it'}`;
    } else if (word.startsWith('-')) {
      const nearest = [...OPTIONS.keys()].sort((a, b) => distance(word, a) - distance(word, b))[0];
      return `unknown option ${word}; the nearest is ${nearest}`;
    } else if (!/^[1-9]\d*$/.test(word)) return `${word} is not a PR number`;
  }
  return '';
};
const wrong = wrongWord();
const at = args.indexOf('--every'),
  every = at >= 0 && Number.isFinite(Number(args[at + 1])) ? Number(args[at + 1]) : 60;
const one = args.includes('--one'),
  noJoin = args.includes('--no-join'), // B-199
  wait = args.includes('--wait'), // F-162-T01
  trainAt = args.indexOf('--train'),
  trainSize = one ? 0 : trainAt >= 0 ? Number(args[trainAt + 1]) : 5;
let prs = args.filter((a, i) => /^\d+$/.test(a) && !['--every', '--train'].includes(args[i - 1]));
// F-141-T01: --expect <pr>=<sha>, the head each named PR may merge on
const expectArgs = args.flatMap((a, i) => (a === '--expect' ? [args[i + 1] ?? ''] : []));
const expected = new Map(expectArgs.map((e) => e.split('=')));
if (
  wrong ||
  !prs.length ||
  (trainAt >= 0 && (one || !(Number.isInteger(trainSize) && trainSize > 0))) ||
  expectArgs.some((e) => !/^\d+=[0-9a-f]{40}$/.test(e) || !prs.includes(e.split('=')[0]))
) {
  if (wrong) console.error(wrong);
  console.error(
    'usage: node tools/merge-when-green.mjs [--train N | --one] [--no-join] [--wait] <PR number>... [--expect <PR>=<sha>]... [--every seconds]',
  );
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
// F-162-T02: an unknown repository has one lock name, and with one name two landers can take over the same stale lock
if (wait && !repoSlug) {
  console.error('--wait needs to know the repository: set GH_REPO=<owner>/<repo>');
  process.exit(64);
}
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
// F-141-T01: one landing queue per repository (header); one lock per repository for the user, whatever clone,
// worktree or folder the lander runs in (review of #468). F-141-T03: '@' cannot appear in an owner or a repository
// name, so no two repositories share a lock. Review of #471: a lander of an older release takes <owner>-<repo>.lock,
// so every lander takes that name first, then this one (kept for one major release, CHANGELOG 13.1.0).
const lockDir = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'merge-when-green');
const lockName = (sep) =>
  join(
    lockDir,
    `${String(repoSlug ?? 'unknown')
      .toLowerCase()
      .replace('/', sep)}.lock`,
  );
const lock = lockName('@'),
  locks = [...new Set([lockName('-'), lock])]; // one name when the repository is unknown
const readLock = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
// F-141-T03: only a watch its lander started skips the lock: the variable names this process's parent, and that
// parent holds the lock; any other run with it set (a variable left in a shell, a copied environment) takes the lock
const parent = Number(process.env.MERGE_WHEN_GREEN_PARENT);
const isWatch = parent === process.ppid && readLock(lock)?.pid === parent;
if (!isWatch) {
  // removed only while it is still this lander's: both names, also when the second one is refused
  process.on('exit', () => {
    for (const file of locks) if (readLock(file)?.pid === process.pid) rmSync(file, { force: true });
  });
  const refuse = (why) => {
    console.log(`${why}: one landing queue per repository, so this run lands nothing`);
    process.exit(10);
  };
  // F-141-T03: a folder that cannot be made, or a filesystem without hard links, is said plainly
  const cannot = (e) => refuse(`the landing queue's lock cannot be made in ${lockDir} (${e.code ?? e.message})`);
  try {
    mkdirSync(lockDir, { recursive: true });
  } catch (e) {
    cannot(e);
  }
  // written whole beside the lock, then linked into place: the lock never exists empty (review of #468)
  const take = (file) => {
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ pid: process.pid, prs }));
      linkSync(tmp, file);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') cannot(e);
      return false;
    } finally {
      rmSync(tmp, { force: true });
    }
  };
  const read = readLock;
  // a lander runs under that PID: a PID that ended, belongs to another user or now runs something else is stale;
  // F-141-T03: when ps itself fails (a host without it), the lock is held
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    try {
      return /merge-when-green/.test(
        execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
    } catch {
      return true;
    }
  };
  // F-162-T01: one try at both names; null when this lander holds them, else why not. A lock this try took is let go
  // before the caller waits, so two waiters holding one name each never wait on each other.
  let unread = new Set(); // the names this lander could not read in its last round
  const acquire = () => {
    const before = unread;
    unread = new Set();
    const busy = (why) => {
      for (const file of locks) if (read(file)?.pid === process.pid) rmSync(file, { force: true });
      return why;
    };
    for (const file of locks) {
      if (take(file)) continue;
      const held = read(file);
      // F-162-T02: the running lander can end, and another waiter take the lock, between the two lines above: a waiting
      // lander refuses only a lock it cannot read in two rounds in a row
      if (wait && !held && !before.has(file)) {
        unread.add(file);
        return busy('another lander let go of the landing queue just now');
      }
      if (!Number.isInteger(held?.pid))
        refuse(`the landing queue's lock ${file} cannot be read (a lander may be writing it; remove it if none runs)`);
      if (alive(held.pid))
        return busy(
          `another lander (PID ${held.pid}) is landing ${(held.prs ?? []).map((n) => `#${n}`).join(', ')} for ${repoSlug ?? 'this repository'} (lock ${file}); give it these PRs once it ends, ${wait ? 'or start one lander with all of them' : 'start one lander with all of them, or run this one with --wait to queue behind it'}`,
        );
      // a stale lock is moved away under a unique name: only the lander whose move succeeded takes over
      const away = `${file}.stale-${process.pid}-${Date.now()}`;
      try {
        renameSync(file, away);
      } catch {
        return busy('another lander took the landing queue just now');
      }
      if (read(away)?.pid !== held.pid) {
        // a newer lander's lock replaced the stale one meanwhile: put it back
        try {
          linkSync(away, file);
        } catch {
          /* yet another lock is there: that one holds the queue */
        }
        rmSync(away, { force: true });
        return busy('another lander took the landing queue just now');
      }
      rmSync(away, { force: true });
      if (!take(file)) return busy('another lander took the landing queue just now');
    }
    return null;
  };
  let busy = acquire(),
    said;
  const since = Date.now();
  for (let round = 0; busy && wait; round++) {
    if (busy !== said) console.log(`waiting for the landing queue (--wait): ${busy}`);
    else if (round % 10 === 0)
      console.log(`still waiting after ${Math.round((Date.now() - since) / 1000)} s (--wait): ${busy}`);
    said = busy;
    await new Promise((r) => setTimeout(r, every * 1000));
    busy = acquire();
  }
  if (busy) refuse(busy);
}
/** F-141-T01: the PR's head is the one --expect named, or this lander's own update-branch merge of it. */
const expectedHead = (pr, head) => {
  const want = expected.get(String(pr));
  if (!want || head === want) return true;
  try {
    const c = JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/commits/${head}`)),
      parents = c.parents.map((x) => x.sha),
      own = ownUpdates.get(String(pr));
    // GitHub's own merge commit (committer web-flow) of the expected head and the base head it was merged from
    if (
      own?.from !== want ||
      c.committer?.login !== 'web-flow' ||
      parents.length !== 2 ||
      parents[0] !== want ||
      !own.base ||
      parents[1] !== own.base
    )
      return false;
  } catch {
    return false;
  }
  expected.set(String(pr), head); // a later update of this branch is a merge of this head
  return true;
};
// Run gh outside any local checkout so `gh pr merge` never fast-forwards a local branch
const ghCwd = tmpdir();
const gh = (...a) => {
  const args = repoSlug && a[0] === 'pr' ? [...a, '--repo', repoSlug] : a;
  // B-158: compare answers carry every file's patch, far over the 1 MiB default
  return execFileSync('gh', args, {
    cwd: ghCwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
};

// what is read of a train's member again
const MEMBER = 'state,isDraft,headRefOid,reviewDecision,statusCheckRollup';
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
// review of #648: a round counts toward PENDING_ROUNDS (and the other ten-round limits) only once about --every seconds
// have passed since the last counted one, so rounds that landing.waitService wakes early keep the limits about ten
// --every intervals long; polling, every round counts, as before (a sleep never ends early; 10% slack for the clock)
let lastCounted = -Infinity;
const countedRound = () => {
  const now = Date.now();
  if (now - lastCounted < every * 900) return 0;
  lastCounted = now;
  return 1;
};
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
// B-134: the job behind a check, read from its details URL (…/actions/runs/<run>/job/<job>), with its run; null when
// unreadable (a failure like any other).
const jobOf = (c) => {
  const m = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(c.detailsUrl ?? '');
  if (!m) return null;
  try {
    return { ...JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/actions/jobs/${m[2]}`)), run: m[1] };
  } catch {
    return null;
  }
};
// B-134: the workflow run of each failing check when every one is a job GitHub cancelled before any runner took it, or
// (B-191) a gate job of such a job's run: named in lander.gateJobs, it started at or after every other job of its run
// ended (so it ran after all it can need, with always()) and only one of its steps failed; the jobs that need the gate
// in the run's workflow file (`needs:`, read at the run's head) are left out of that, and when they failed they are
// rerun with it (B-192). Null otherwise: a job that ran and failed is never
// rerun, nor a run GitHub already reran (its attempt above 1: a restarted lander forgets its own reruns).
// B-191: the gate jobs the project names in .harness.json (`lander.gateJobs`); none named, none is rerun
const gateJobs = (() => {
  let names;
  try {
    names = JSON.parse(readFileSync('.harness.json', 'utf8')).lander?.gateJobs ?? [];
  } catch {
    return [];
  }
  if (Array.isArray(names) && names.every((n) => typeof n === 'string' && n)) return names;
  console.log(`.harness.json lander.gateJobs must be a list of job names (["validate"]), not ${JSON.stringify(names)}`);
  process.exit(1);
})();
// F-160-T01, F-173-T31: the local services a project may name in .harness.json (landing-service.mjs)
const { nextRound, refusals, checkOf, toHand } = landingServices({
  repo: repoSlug,
  every,
  settings: (base) => patient(`${base}: gh api contents`, () => baseSettings(base)),
  handed: isWatch ? JSON.parse(process.env.MERGE_WHEN_GREEN_CHECKS || '{}') : undefined,
});
/** Every job of a workflow run, page by page. */
const runJobs = (run) => {
  const all = [];
  for (let page = 1; ; page++) {
    const { jobs = [], total_count: total } = JSON.parse(
      gh('api', `repos/${repoOwner}/${repoName}/actions/runs/${run}/jobs?per_page=100&page=${page}`),
    );
    all.push(...jobs);
    if (!jobs.length || all.length >= total) return all;
  }
};
// B-192: the names of the jobs that need a gate job, directly or through other jobs, read from the `needs:` of the
// run's workflow file at the run's head; an empty set when the file cannot be read or parsed, or when two of its jobs
// share a display name (no job is a dependant).
const workflowNeeds = (text) => {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (at < 0) return null;
  const jobs = new Map(); // job id → { name, needs }
  let job, indent, list;
  for (const line of lines.slice(at + 1)) {
    if (/^\S/.test(line)) break;
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const pad = /^ */.exec(line)[0].length;
    indent ??= pad;
    if (pad === indent) {
      const m = /^ *([\w-]+):\s*$/.exec(line);
      if (!m) return null;
      jobs.set(m[1], (job = { name: m[1], needs: [] }));
      list = false;
      continue;
    }
    if (!job) return null;
    const item = /^ *- *['"]?([\w-]+)['"]? *$/.exec(line);
    if (list && item) {
      job.needs.push(item[1]);
      continue;
    }
    list = false;
    const key = /^ *(name|needs):\s*(.*?)\s*$/.exec(line);
    if (!key || pad !== indent * 2) continue;
    const value = key[2].replace(/^(['"])(.*)\1$/, '$2');
    if (key[1] === 'name') job.name = value;
    else if (!value) list = true;
    else
      job.needs = value
        .replace(/^\[|\]$/g, '')
        .split(',')
        .map((n) => n.trim().replace(/^(['"])(.*)\1$/, '$2'));
  }
  return jobs;
};
const dependantsOf = (run, gateName) => {
  try {
    const { path, head_sha: sha } = JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/actions/runs/${run}`));
    if (!path || !sha) return new Set();
    const { content } = JSON.parse(contents(`${path}?ref=${sha}`));
    const jobs = workflowNeeds(Buffer.from(content, 'base64').toString('utf8'));
    // two jobs with one display name: a check's name cannot tell them apart, so none is a dependant
    if (!jobs || new Set([...jobs.values()].map((j) => j.name)).size !== jobs.size) return new Set();
    const gate = [...jobs].find(([, j]) => j.name === gateName)?.[0];
    if (!gate) return new Set();
    const ids = new Set([gate]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [id, j] of jobs) if (!ids.has(id) && j.needs.some((n) => ids.has(n))) grew = ids.add(id);
    }
    ids.delete(gate);
    return new Set([...ids].map((id) => jobs.get(id).name));
  } catch {
    return new Set(); // unreadable: no job is a dependant
  }
};
const unstartedRuns = (failing) => {
  if (!failing.some((c) => String(c.conclusion).toUpperCase() === 'CANCELLED')) return null;
  const jobs = failing.map(jobOf);
  if (jobs.some((j) => !j || (j.run_attempt ?? 1) > 1)) return null;
  const cut = jobs.map(
    (j, k) => String(failing[k].conclusion).toUpperCase() === 'CANCELLED' && !j.runner_name && !(j.steps ?? []).length,
  );
  const gate = (j, name) => {
    if (!gateJobs.includes(name) || !jobs.some((u, k) => cut[k] && u.run === j.run)) return false;
    if ((j.steps ?? []).filter((s) => String(s.conclusion).toLowerCase() === 'failure').length > 1) return false;
    const start = Date.parse(j.started_at);
    // B-192: the jobs that need the gate in the workflow file (full-suite, always()) run after it: they do not count
    const after = dependantsOf(j.run, name);
    let others;
    try {
      others = runJobs(j.run).filter((o) => o.id !== j.id && !after.has(o.name));
    } catch {
      return false; // unreadable: a failure like any other
    }
    if (!others.every((o) => start >= Date.parse(o.completed_at))) return false;
    return after;
  };
  const gates = jobs.map((j, k) => !cut[k] && gate(j, failing[k].name || failing[k].context));
  // B-192: a failing job that needs such a gate in the workflow file is rerun with it
  const dependant = (j, name) => jobs.some((g, k) => gates[k] && g.run === j.run && gates[k].has(name));
  return jobs.every((j, k) => cut[k] || gates[k] || dependant(j, failing[k].name || failing[k].context))
    ? jobs.map((j) => j.run)
    : null;
};
// F-149-T02: a CI workflow cancels a PR's run when a newer push supersedes it (its concurrency group): when every
// failing check is a job cancelled on another head than the PR's, that run was superseded, not failed; the lander waits
// for the new head's run and never reruns the old one. Unreadable jobs count as failures.
const superseded = (failing, head) =>
  failing.length > 0 &&
  failing.every((c) => String(c.conclusion).toUpperCase() === 'CANCELLED') &&
  failing.every((c) => {
    const j = jobOf(c);
    return Boolean(j?.head_sha) && j.head_sha !== head;
  });
const sayingSuperseded = (pr, failing) =>
  failing.forEach((c) =>
    console.log(`#${pr}: ${c.name || c.context} was cancelled by a newer push; waiting for the new run`),
  );
const rerunWhy = (c) =>
  String(c.conclusion).toUpperCase() === 'CANCELLED'
    ? 'was cancelled before any runner took it'
    : 'failed only because a job it needs never started';
const rerun = new Map(); // `${pr}\0${check name}` rerun once already → the cancelled job's details URL
const failedAt = new Map(),
  updatedFrom = new Map(),
  ownUpdates = new Map(), // F-141-T01: PR → the head and base head this run last updated the branch from
  waitedOn = new Map();
const heldBack = new Set(); // PRs told once that they wait for a CI slot (B-148)
const queued = new Set(),
  leftQueue = new Set();
// a train's watch: its members' PR numbers and the heads merged into it (set by its lander alone; review of #453)
const trainHeads = isWatch ? Object.entries(JSON.parse(process.env.MERGE_WHEN_GREEN_TRAIN || '{}')) : [];
const trainUnchecked = isWatch ? (process.env.MERGE_WHEN_GREEN_UNCHECKED ?? '').split(',') : [];
const { queueOf, takeOut } = mergeQueue({ gh, owner: repoOwner, name: repoName });
/** How many commits of the base branch the inspected head lacks, and the base branch's head it compared with; throws
 *  when GitHub does not answer. */
const behindBy = (base, head) => {
  const r = JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/compare/${base}...${head}`));
  if (!Number.isInteger(r?.behind_by)) throw Error('no compare answer');
  return { behind: r.behind_by, baseHead: r.base_commit?.sha };
};
/** A failed `gh` call: waits for the next round; the tenth of a kind in a row gives up (exit 1). */
const ghFailed = (pr, e, kind) => {
  if (++failures[kind] < 10) return;
  console.error(`#${pr}: gh failed ${failures[kind]} times in a row: ${String(e.stderr || e.message).trim()}`);
  process.exit(1);
};
// F-136-T02: --train N. The watch of one PR is this tool run on that PR alone, so a train lands exactly as a PR does;
// the watch of a train is given its members' heads, checked again just before it merges (review of #453).
// A signal to the lander goes to the watch it started: the lander waits for it to end, then exits and releases the
// lock (review of #468).
// NERV:F-191-T26: a stopped lander closes the train it opened itself, and no other.
let watching = null,
  stopping = null,
  ownTrain = null;
const stop = async () => {
  const t = ownTrain;
  try {
    const merged = () => JSON.parse(gh('pr', 'view', String(t.train), '--json', 'state')).state === 'MERGED';
    if (t?.branch && !(t.train && (await patient(`#${t.train}: gh pr view`, merged)))) {
      await dropTrain(t);
      console.log(`train #${t.train ?? t.branch}: closed unmerged, its branch deleted: the lander was stopped`);
    }
  } catch (e) {
    console.log(e.message);
  }
  process.exit(stopping === 'SIGINT' ? 130 : 143);
};
for (const sig of ['SIGINT', 'SIGTERM'])
  process.on(sig, () => {
    const again = stopping;
    stopping = sig;
    if (watching) watching.kill(sig);
    else if (!again) void stop();
    else console.log(`stopping: closing train #${ownTrain?.train ?? '?'} first`);
  });
const watch = (pr, members = []) =>
  new Promise((resolve) => {
    watching = spawn(
      process.execPath,
      [
        fileURLToPath(import.meta.url),
        '--one',
        String(pr),
        '--every',
        String(every),
        ...(expected.has(String(pr)) ? ['--expect', `${pr}=${expected.get(String(pr))}`] : []),
      ],
      {
        stdio: 'inherit',
        env: {
          ...process.env,
          MERGE_WHEN_GREEN_PARENT: String(process.pid),
          MERGE_WHEN_GREEN_TRAIN: JSON.stringify(Object.fromEntries(members.map((m) => [m.n, m.headRefOid]))),
          MERGE_WHEN_GREEN_UNCHECKED: String(members.flatMap((m) => (m.unchecked ? m.n : []))),
          MERGE_WHEN_GREEN_CHECKS: JSON.stringify(toHand()),
        },
      },
    );
    watching.on('exit', (code) => {
      watching = null;
      if (stopping) void stop();
      else resolve(code ?? 1);
    });
  });
const run = (cwd, cmd, ...a) =>
  execFileSync(cmd, a, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 256 * 1024 * 1024,
  }).trim(); // B-188
/** B-209: why a worktree must stay because of a process, or '' when no process uses it. */
const inUse = async (path) => {
  try {
    const { processFiles, processUsing } = await import('./worktree-sweep.mjs');
    const user = processUsing(processFiles(), realpathSync(path));
    if (user === undefined) return '';
    if (user) return `its worktree ${path} is in use by process ${user.pid}`;
  } catch {
    /* no sweep beside this tool, an older one, or an error: it cannot be told */
  }
  return `cannot tell whether a process uses its worktree ${path}`;
};
/** B-224: why a worktree must stay because only its own log names a commit made there, or '' when none is. The sweep's
 *  own test; inUse has already kept the worktree when there is no sweep beside this tool. */
const onlyName = async (path) => {
  const { onlyNamedHere } = await import('./worktree-sweep.mjs');
  const lost = onlyNamedHere?.(path);
  if (!lost) return `cannot tell whether only the log of its worktree ${path} names a commit`;
  return lost.length
    ? `only the log of its worktree ${path} names the commit ${lost.map((c) => c.slice(0, 9)).join(', ')}`
    : '';
};
/** B-163: in a checkout, removes the worktree (never the primary one, nor the one it runs in) and the local branch
 *  whose head is the head that merged, when it has nothing uncommitted; one with uncommitted work is kept and named. */
const tidy = async (pr, head) => {
  if (!inCheckout || !head) return;
  try {
    const here = run('.', 'git', 'rev-parse', '--show-toplevel');
    const trees = run('.', 'git', 'worktree', 'list', '--porcelain')
      .split('\n\n')
      .slice(1)
      .map((e) => Object.fromEntries(e.split('\n').map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)])));
    for (const w of trees.filter((x) => x.HEAD === head && x.branch && x.worktree !== here)) {
      if (run(w.worktree, 'git', 'status', '--porcelain')) {
        console.log(`#${pr}: its worktree ${w.worktree} has uncommitted changes: kept`);
        continue;
      }
      const why = (await inUse(w.worktree)) || (await onlyName(w.worktree));
      if (why) {
        console.log(`#${pr}: ${why}: kept`);
        continue;
      }
      run('.', 'git', 'worktree', 'remove', w.worktree);
      run('.', 'git', 'branch', '-q', '-D', w.branch.replace(/^refs\/heads\//, ''));
      console.log(`#${pr}: removed its worktree ${w.worktree} and its local branch`);
    }
  } catch (e) {
    console.log(`#${pr}: its worktree was not removed: ${String(e.stderr || e.message).trim()}`);
  }
};
/** The ready PRs as trains: the records-only ones first, then the code ones; each keeps the queue order. */
const byKind = async (ready) => {
  const base = ready[0].baseRefName;
  await patient('git fetch', () =>
    run('.', 'git', 'fetch', '-q', 'origin', base, ...ready.map((m) => `pull/${m.n}/head`)),
  );
  const recordsOnly = (m) => {
    try {
      const files = run('.', 'git', 'diff', '--no-renames', '--name-only', `origin/${base}...${m.headRefOid}`)
        .split('\n')
        .filter(Boolean);
      return files.length > 0 && files.every((f) => RECORDS_ONLY.test(f));
    } catch {
      return false; // files that cannot be read: code
    }
  };
  const records = ready.filter(recordsOnly);
  return [records, ready.filter((m) => !records.includes(m))].filter((t) => t.length);
};
/** B-206: the exit of a watch whose PR needs a full run before it may merge. */
const NEEDS_FULL_RUN = 11;
/** Review of #678: a train is a branch of this repository, so its CI would run a fork's code with this repository's
 *  rights; a PR whose fork field is missing counts as one (as in B-199). */
const FORK = 'from a fork (or its origin is not known), so it is never put on a train branch';
const contents = (path) => gh('api', `repos/${repoOwner}/${repoName}/contents/${path}`);
const baseSettings = settingsOn(contents);
/** B-206: whether the base branch's planner lets a PR run a selection of the tests, and its full job; throws on doubt. */
const selection = (base) => {
  const { verification: v } = JSON.parse(baseSettings(base) ?? '{}');
  return v?.enabled === true && v.level !== 'records' ? v : null;
};
const filesOf = (pr, page) =>
  JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/pulls/${pr}/files?per_page=100&page=${page}`));
const { records, unchecked } = joiner(filesOf, contents);
/** B-206: why a green PR may not merge on its own run, or '' when it may. */
const needsFullRun = (pr, { baseRefName, statusCheckRollup }, behindForTrain) => {
  try {
    const planner = selection(baseRefName);
    if (!planner || recordsReader(filesOf)(pr)) return '';
    // review of #678: only in the planner's workflow; a job of that name in another one says nothing
    const workflow = `.github/workflows/${planner.workflow}`;
    const full = statusCheckRollup.filter((c) => {
      const id = c.name === planner.fullJob && /\/actions\/runs\/(\d+)\//.exec(c.detailsUrl ?? '')?.[1];
      return id && JSON.parse(gh('api', `repos/${repoOwner}/${repoName}/actions/runs/${id}`)).path === workflow;
    });
    if (!full.length || full.some((c) => c.conclusion !== 'SUCCESS'))
      return 'its run was only a selection of the tests';
    // an updated branch runs again, perhaps only a selection: the lander's own watch leaves it to a train at once
    return behindForTrain ? 'its run after an update could be only a selection of the tests' : '';
  } catch (e) {
    return `whether its run was full cannot be read (${String(e.stderr || e.message).trim()})`;
  }
};
/** A round. Once a signal came, what was asleep stays so, and only the closing of the train goes on, in short rounds. */
const sleep = (closing = stopping) =>
  new Promise((r) => setTimeout(() => (closing || !stopping) && r(), (closing ? Math.min(every, 2) : every) * 1000));
/** B-180: just after a push GitHub can still report the previous head's conflict for a short while, so a CONFLICTING
 *  answer is read again, twice at most and up to 20 s apart, before it counts. `view` reads the PR again. */
const settleConflict = async (p, view) => {
  for (let k = 0; k < 2 && p.state === 'OPEN' && p.mergeable === 'CONFLICTING'; k++) {
    await new Promise((r) => setTimeout(r, Math.min(every, 20) * 1000));
    p = JSON.parse(await view());
  }
  return p;
};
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
  ownTrain = null;
};
const committedViews = () => {
  try {
    const stamp = JSON.parse(readFileSync('.harness.json', 'utf8')),
      w = stamp.workItems;
    // F-140-T02: as solution.mjs reads it: unset means built from a 13 stamp, committed below it
    const views = w?.views ?? (Number(String(stamp.version).split('.')[0]) >= 13 ? 'built' : 'committed');
    return Boolean(w?.enabled) && views === 'committed';
  } catch {
    return false; // no settings: no views to rebuild
  }
};
/**
 * The step files under `dir` that name one of the members in their prs, each with the members it names (F-155-T03).
 * None in a project on a Harness before 14.13.0: its check refuses a step with a history, and this lander may be newer
 * than the project it lands in (review of #699).
 */
const memberSteps = (dir, members) => {
  let settings;
  try {
    settings = JSON.parse(readFileSync(join(dir, '.harness.json'), 'utf8'));
  } catch {
    return []; // no settings: no Harness that is known to accept a history
  }
  const [major, minor] = String(settings.version ?? '')
    .split('.')
    .map(Number);
  if (!(major > 14 || (major === 14 && minor >= 13))) return [];
  const tasks = settings.workItems?.tasks ?? 'docs/work/tasks';
  if (!existsSync(join(dir, tasks))) return [];
  return readdirSync(join(dir, tasks))
    .filter((f) => f.endsWith('.json'))
    .sort()
    .flatMap((f) => {
      try {
        const step = JSON.parse(readFileSync(join(dir, tasks, f), 'utf8'));
        const landed = members.filter((m) => Array.isArray(step.prs) && step.prs.some((p) => p?.pr === Number(m.n)));
        return landed.length ? [{ path: `${tasks}/${f}`, step, landed }] : [];
      } catch {
        return []; // check:work reports a step file that is not JSON
      }
    });
};
/**
 * The step with its history: in its place when it has one, else just before `validation`, lines a PR hardly ever
 * changes; as the last field it collided with every open PR that adds a last field (review of #699).
 */
const withHistory = (step, history) => {
  if (step.history || !('validation' in step)) return { ...step, history };
  return Object.fromEntries(
    Object.entries(step).flatMap((e) => (e[0] === 'validation' ? [['history', history], e] : [e])),
  );
};
/**
 * Merges the members into a worktree from the base branch, names the train in the history of the steps that name its
 * members (F-155-T03; in the reconciliation log for a member no step names), pushes it once
 * and opens the train PR; fills `t` as it goes (members merged and left out, branch, train number), so a failure can
 * drop what exists. `alone`: one member is enough (B-206).
 */
const buildTrain = async (members, t, alone) => {
  const base = members[0].baseRefName,
    views = committedViews(),
    dir = mkdtempSync(join(tmpdir(), 'merge-train-'));
  await patient('git fetch', () =>
    run('.', 'git', 'fetch', '-q', 'origin', base, ...members.map((m) => `pull/${m.n}/head`)),
  );
  run('.', 'git', 'worktree', 'add', '-q', '--detach', dir, `origin/${base}`);
  const commits = new Map(); // each member's own merge commit
  try {
    const git = (...a) => run(dir, 'git', ...a);
    for (const m of members) {
      try {
        git('merge', '--no-ff', '-q', '-m', `Merge PR #${m.n} (merge train)`, m.headRefOid);
        t.members.push(m);
        commits.set(m.n, git('rev-parse', 'HEAD'));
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
        commits.set(m.n, git('rev-parse', 'HEAD'));
      } else {
        git('merge', '--abort');
        t.leftOut.push(m);
        wentBack.set(m.n, 8);
        console.log(`#${m.n}: conflicts with the train (${conflicted.join(', ')}); left out, back to its owner`);
      }
    }
    if (t.members.length < (alone ? 1 : 2)) return;
    if (views) {
      run(dir, process.execPath, 'tools/work-items.mjs', 'build');
      if (git('status', '--porcelain')) {
        git('add', '-A');
        git('commit', '-q', '-m', 'Regenerate the views (merge train)');
      }
    }
    // B-177: the archive recap is derived from the archive files members append to (merge=union); merged together it
    // is stale (Bricks train #384), so the train rebuilds it with the project's own tool. A tool that refuses (an
    // interleaved archive, B-160) writes nothing: the train's CI names it.
    if (existsSync(join(dir, 'tools/archive-recap.mjs'))) {
      try {
        run(dir, process.execPath, 'tools/archive-recap.mjs');
      } catch (e) {
        console.log(`archive recap not rebuilt: ${String(e.stderr || e.message).trim()}`);
      }
      if (git('status', '--porcelain')) {
        git('add', '-A');
        git('commit', '-q', '-m', 'Regenerate the archive recap (merge train)');
      }
    }
    const branch = `train/${t.members.map((m) => m.n).join('-')}`,
      list = t.members.map((m) => `#${m.n}`).join(', ');
    const date = new Date().toISOString().slice(0, 10),
      logFile = `docs/archive/reconciliation-${date.slice(0, 4)}.md`;
    const steps = memberSteps(dir, t.members);
    // the log names the members that no step does
    const logged = t.members.filter((m) => !steps.some((s) => s.landed.includes(m)));
    const loggedList = logged.map((m) => `#${m.n}`).join(', ');
    const place = [
      steps.length && `The history of ${steps.map((s) => s.step.id).join(', ')} names it.`,
      logged.length && `${logFile} names it${steps.length ? ` for ${loggedList}` : ''}.`,
    ]
      .filter(Boolean)
      .join(' ');
    if (logged.length) mkdirSync(join(dir, 'docs/archive'), { recursive: true });
    const log = join(dir, logFile);
    const before = existsSync(log) ? readFileSync(log, 'utf8') : `# Reconciliation log ${date.slice(0, 4)}\n`;
    const name = (train) => {
      for (const { path, step, landed } of steps) {
        const entries = landed.map((m) => ({
          date,
          text: 'Landed in a merge train',
          pr: Number(m.n),
          train,
          commit: commits.get(m.n),
        }));
        const history = [...(step.history ?? []), ...entries];
        writeFileSync(join(dir, path), `${JSON.stringify(withHistory(step, history), null, 2)}\n`);
        git('add', path);
      }
      if (!logged.length) return;
      writeFileSync(
        log,
        `${before.trimEnd()}\n\n## ${date} — merge train #${train}\n\nMerge train #${train}: ${loggedList}, merged together from ${base}${steps.length ? " with PRs that their steps' history names," : ''} and tested by one CI run; each PR keeps its own merge commit and its own record names.\n`,
      );
      git('add', logFile);
    };
    // review of #453: the first push already names the train (CI wants the PR named on its branch), so one train is
    // one CI run; the number is predicted as work:pr does
    const predicted = await patient('gh api graphql (next number)', nextNumber);
    name(predicted);
    git(
      'commit',
      '-q',
      '-m',
      `Name merge train #${predicted} in ${steps.length ? "its members' steps" : 'the reconciliation log'}`,
    );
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
        `Merge train (merge-when-green --train): each PR merged from ${base} with its own merge commit, tested together by one CI run. ${place}\n\n${t.members.map((m) => `- #${m.n} ${m.title}`).join('\n')}\n`,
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
// review of #471: the PRs a train sent back to their owners, with the exit each gives (3 broke it, 8 conflicted)
const wentBack = new Map();
/** Lands the members as one train, splitting a failing one in halves; returns the exit code. `alone`: a train of its
 *  own for one PR that needs a full run (B-206). */
const landTrain = async (members, alone = false) => {
  const brokeIt = () => {
    console.log(`#${members[0].n}: broke the train; back to its owner`);
    wentBack.set(members[0].n, 3);
    return 3;
  };
  if (members.length === 1 && !alone) {
    const code = await watch(members[0].n);
    if (code === NEEDS_FULL_RUN && inCheckout && members[0].isCrossRepository === false)
      return landTrain(members, true);
    return code === 2 || code === 3 ? brokeIt() : code;
  }
  const t = { members: [], leftOut: [] };
  ownTrain = t;
  const landed = async () => {
    try {
      await buildTrain(members, t, alone);
    } catch (e) {
      console.log(String(e.stderr || e.message).trim());
      if (e.leftover) return 9; // another run's branch: nothing of it is deleted
      await dropTrain(t);
      return 1;
    }
    if (!t.train) return t.members.length ? landTrain(t.members) : 0;
    const code = await watch(t.train, t.members);
    if (code === 0) {
      ownTrain = null;
      for (const m of t.members)
        for (let round = 1; ; round++) {
          const view = () => JSON.parse(gh('pr', 'view', String(m.n), '--json', 'state')).state;
          if ((await patient(`#${m.n}: gh pr view`, view)) === 'MERGED') {
            console.log(`#${m.n}: merged (train #${t.train})`);
            await tidy(m.n, m.headRefOid);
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
    if (split && !alone)
      console.log(
        `train #${t.train} failed; splitting it: ${halves.map((h) => h.map((m) => `#${m.n}`).join(', ')).join(' | ')}`,
      );
    // review of #453: every failing train is closed and its branch deleted, not only a split one
    await dropTrain(t);
    if (!split) {
      console.log(`train #${t.train}: closed unmerged, its branch deleted`);
      return code;
    }
    if (alone) return brokeIt();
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
    // review of #471: PRs of the repository that joined this run (F-141-T02), and those left to their owners since
    const joined = new Set(),
      dropped = new Set();
    // B-184: rounds the ready PRs have waited for running checks, whatever heads those PRs get meanwhile
    let held = 0;
    /** Keeps the exit of the first PR that went back; a 3 beats an 8, as in landTrain (review of #455). */
    const back = (c) => {
      if (!code || (code === 8 && c === 3)) code = c;
    };
    /** landing.mergeCheck said no: named; the exit is 6 unless the PR only joined this run. */
    const refused = (n, why) => {
      say(`#${n}: not merged: ${why}`);
      if (joined.has(n)) dropped.add(n);
      else back(6);
    };
    for (;;) {
      const ready = [],
        later = [],
        running = [],
        counts = countedRound();
      let overdue = false; // a PR pending for PENDING_ROUNDS on one head, or ready PRs held as long (B-184): they land
      /** B-152: a PR whose checks run is waited for, so the train takes it once they pass; counted per head. */
      const waitFor = (n, head) => {
        const last = pendingRounds.get(n);
        const rounds = last?.head === head ? last.rounds + counts : 1;
        pendingRounds.set(n, { head, rounds });
        if (joined.has(n) && rounds >= PENDING_ROUNDS) {
          // review of #471: a joined PR never holds the lander: left to its owner once overdue
          say(`#${n}: joined this run; its checks pending for ${PENDING_ROUNDS} rounds, so it is left to its owner`);
          dropped.add(n);
          return;
        }
        say(`#${n}: checks running; waiting`);
        if (rounds >= PENDING_ROUNDS) {
          overdue = true;
          say(`#${n}: checks pending for ${PENDING_ROUNDS} rounds; the ready PRs land without it`);
        }
        running.push(n);
      };
      for (const n of prs) {
        const view = () =>
          patient(`#${n}: gh pr view`, () =>
            gh(
              'pr',
              'view',
              n,
              '--json',
              'state,isDraft,isCrossRepository,mergeable,reviewDecision,headRefOid,baseRefName,title,statusCheckRollup',
            ),
          );
        const p = await settleConflict(JSON.parse(await view()), view);
        if (p.state === 'MERGED') {
          say(`#${n}: merged`);
          await tidy(n, p.headRefOid);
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
        // F-141-T03: a head --expect did not name stops at once, before any wait for its checks
        if (!why && !expectedHead(n, p.headRefOid)) why = 'its head is not the one --expect named';
        // a superseded run waits as a pending one does, its rounds counted below (review of #583)
        const stale = !why && failing.length > 0 && !replaced && superseded(failing, p.headRefOid);
        if (stale) {
          sayingSuperseded(n, failing);
          failedAt.delete(n);
        }
        if (!why && failing.length && !replaced && !stale) {
          // a failure counts when seen twice on the same head, as on the path of one PR (review of #455)
          if (failedAt.get(n) !== p.headRefOid) {
            failedAt.set(n, p.headRefOid);
            running.push(n);
            continue;
          }
          // B-134: jobs cancelled before any runner took them (and gates that failed on them, B-191) are rerun once
          const runs = failing.some((c) => rerun.has(key(c))) ? null : unstartedRuns(failing);
          if (runs) {
            try {
              for (const r of new Set(runs)) {
                gh('run', 'rerun', r, '--failed', ...(repoSlug ? ['--repo', repoSlug] : []));
                failing.forEach((c, k) => {
                  if (runs[k] !== r) return;
                  rerun.set(key(c), c.detailsUrl);
                  console.log(`#${n}: ${c.name || c.context} ${rerunWhy(c)}; rerunning it once`);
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
        const green = checks.length > 0 && checks.every((c) => outcome(c) === 'pass') && p.mergeable === 'MERGEABLE';
        if (!why && !green && !(inCheckout && !failing.length && unchecked({ ...p, n }))) {
          waitFor(n, p.headRefOid);
          continue;
        }
        if (!why && ready.length && p.baseRefName !== ready[0].baseRefName)
          why = `based on ${p.baseRefName}, not ${ready[0].baseRefName}`;
        if (why) {
          say(`#${n}: not ready (${why})`);
          // review of #471: a joined PR is only named, and never taken again; the exit is the listed PRs'
          if (joined.has(n)) dropped.add(n);
          else if (why === 'closed' || why.startsWith('its head is not')) back(6);
          else if (why === 'conflicts with its base') back(2);
          else if (why.startsWith('a check failed')) back(3);
        } else ready.push({ ...p, n, unchecked: !green });
      }
      const next = await nextTrain(ready, trainSize, { records, refusals });
      ready.splice(0, ready.length, ...next.ready);
      for (const p of next.wait) waitFor(p.n, p.headRefOid);
      for (const p of next.later) {
        say(`#${p.n}: ready; left for the next train`);
        later.push(p.n);
      }
      for (const p of ready.filter((r) => r.unchecked))
        say(`#${p.n}: changes only records; it waits for no checks of its own: the train's run is its check`);
      // review of #471: once the listed PRs are settled (landed or back to their owners), joined ones are dropped
      const left = [...ready.map((p) => p.n), ...running, ...later];
      if (left.length && left.every((n) => joined.has(n))) {
        for (const n of left) say(`#${n}: joined this run; the listed PRs are settled, so it is left to its owner`);
        process.exit(code);
      }
      // F-141-T02: a train of one lands alone only when no other PR of the repository is ready or running its checks:
      // those join this run (drafts, conflicting or failing PRs, trains and other bases stay their owners')
      if (!noJoin && ready.length === 1 && !running.length && !later.length) {
        const open = JSON.parse(
          await patient('gh pr list', () =>
            gh(
              'pr',
              'list',
              '--state',
              'open',
              '--limit',
              '100',
              '--json',
              'number,isDraft,isCrossRepository,mergeable,headRefName,headRefOid,baseRefName,statusCheckRollup',
            ),
          ),
        );
        const joining = open.filter(
          (p) =>
            !prs.includes(String(p.number)) &&
            !dropped.has(String(p.number)) &&
            !p.isDraft &&
            p.isCrossRepository === false && // B-199: a fork's PR, or one whose field is missing, is never taken unattended
            (p.statusCheckRollup ?? []).length && // review of #471: a PR with no checks would be waited for forever
            p.mergeable !== 'CONFLICTING' &&
            !p.headRefName.startsWith('train/') &&
            p.baseRefName === ready[0].baseRefName &&
            !(p.statusCheckRollup ?? []).some((c) => outcome(c) === 'fail'),
        );
        for (const p of joining) {
          const checks = p.statusCheckRollup ?? [];
          say(
            checks.length && checks.every((c) => outcome(c) === 'pass')
              ? `#${p.number}: another ready PR of this repository; it joins the train`
              : `#${p.number}: another PR of this repository runs its checks; waiting for it`,
          );
          prs.push(String(p.number));
          joined.add(String(p.number));
          expected.set(String(p.number), p.headRefOid); // review of #471: it lands only on the head it joined with
        }
        if (joining.length) {
          held = 0; // review of #559: a joined PR gets the full wait, not what the ready ones already waited
          continue;
        }
      }
      const rest = prs.filter((n) => running.includes(n) || later.includes(n));
      held = running.length && ready.length ? (held ? held + counts : 1) : 0;
      if (held >= PENDING_ROUNDS && !overdue) {
        overdue = true;
        say(`#${ready[0].n}: ready for ${PENDING_ROUNDS} rounds; the train lands without the PRs still running`);
      }
      if (running.length && !(overdue && ready.length)) {
        prs = [...rest, ...ready.map((p) => p.n)].sort((a, b) => prs.indexOf(a) - prs.indexOf(b));
        await nextRound(prs);
        continue;
      }
      const no = await refusals(ready.map((p) => ({ pr: p.n, head: p.headRefOid, base: p.baseRefName })));
      for (const p of ready.filter((r) => no.has(r.n))) refused(p.n, no.get(p.n));
      ready.splice(0, ready.length, ...ready.filter((p) => !no.has(p.n)));
      if (!ready.length && no.size && rest.length) {
        prs = rest;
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
      const own = inCheckout ? ready.filter((p) => p.isCrossRepository === false) : [],
        alone = ready.filter((p) => !own.includes(p));
      if (inCheckout) for (const p of alone) say(`#${p.n}: ${FORK}; it lands alone, on its own checks`);
      const trains = [...(own.length ? await byKind(own) : []), ...alone.map((p) => [p])];
      for (const [k, members] of trains.entries()) {
        // review of #458: in a checkout every train, one PR included, stops on a leftover train branch that shares a
        // member (it may be another lander's live train); outside one there is no checkout to look from, as with --one
        const stale = inCheckout ? await leftovers(members.map((p) => p.n)) : [];
        for (const b of stale) console.log(leftoverSaid(b));
        if (stale.length) process.exit(9);
        let landed = await landTrain(members);
        // F-141-T05: in a checkout, a train closed unmerged (exit 6) because joined PRs were closed, made drafts or got
        // new heads: they are named and left to their owners, and the train is built again from the others still open
        let left = members;
        while (landed === 6 && (left.length > 1 || (await checkOf(left[0].baseRefName)))) {
          const now = new Map();
          for (const m of left)
            now.set(
              m.n,
              await patient(`#${m.n}: gh pr view`, () => JSON.parse(gh('pr', 'view', String(m.n), '--json', MEMBER))),
            );
          const changed = left.filter((m) => {
            const v = now.get(m.n);
            return v.state !== 'MERGED' && (v.state !== 'OPEN' || v.isDraft || v.headRefOid !== m.headRefOid);
          });
          const open = left.filter((m) => !changed.includes(m) && now.get(m.n).state === 'OPEN');
          const no = await refusals(open.map((m) => ({ pr: m.n, head: m.headRefOid, base: m.baseRefName })));
          for (const m of open.filter((x) => x.unchecked && !no.has(x.n) && uncheckedProblem(now.get(x.n), outcome)))
            no.set(m.n, uncheckedProblem(now.get(m.n), outcome));
          if (!(changed.length || no.size) || changed.some((m) => !joined.has(m.n))) break;
          for (const [n, why] of no) refused(n, why);
          for (const m of changed) {
            say(`#${m.n}: joined this run; it changed during the train, so it is left to its owner`);
            dropped.add(m.n);
          }
          left = open.filter((m) => !no.has(m.n));
          landed = left.length ? await landTrain(left) : 0;
        }
        // F-141-T04: a joined PR landing alone that was closed or got a new head in its own watch (exit 6) is named and
        // left to its owner, never the exit nor taken again (a train of one never exits 7); F-141-T05: so is one whose
        // watch left the merge queue (4) or whose branch GitHub refused to update (5): each is that PR's alone
        // review of #479: a train rebuilt down to one joined PR counts as that PR landing alone
        if ([4, 5, 6, NEEDS_FULL_RUN].includes(landed) && left.length === 1 && joined.has(left[0].n)) {
          say(`#${left[0].n}: joined this run; its watch ended with exit ${landed}, so it is left to its owner`);
          dropped.add(left[0].n);
          continue;
        }
        if (![0, 3, 8].includes(landed)) {
          const unseen = [
            ...trains
              .slice(k + 1)
              .flat()
              .map((p) => p.n),
            ...rest,
          ];
          if (unseen.length) console.log(`not looked at: ${unseen.map((n) => `#${n}`).join(', ')}`);
          process.exit(landed);
        }
        // review of #471: a joined PR that went back is named (above), never the exit
        for (const p of members) if (wentBack.has(p.n) && !joined.has(p.n)) back(wentBack.get(p.n));
      }
      if (!rest.length) process.exit(code);
      prs = rest;
      held = 0;
    }
  } catch (e) {
    console.log(e.message); // a call that kept failing, or a train that could not be dropped: a message, not a stack
    process.exit(1);
  }
}
for (;;) {
  const left = [],
    counts = countedRound();
  const inCI = []; // B-148: PRs ahead of the current one this round whose checks are running (not drafts, not held)
  /** Keeps the PR for the next round; `ci`: its checks are running, so it takes one of the two CI places. */
  const wait = (pr, ci) => {
    left.push(pr);
    if (ci) inCI.push(pr);
  };
  for (const pr of prs) {
    /** The PRs a stop here leaves, for its last line. */
    const notLanded = () => {
      const rest = [...left, ...prs.slice(prs.indexOf(pr) + 1)].map((n) => `#${n}`).join(', ');
      return rest && `; not landed: ${rest}`;
    };
    let p, q;
    try {
      const view = () =>
        gh(
          'pr',
          'view',
          pr,
          '--json',
          'state,mergeable,isDraft,isCrossRepository,headRefOid,baseRefName,statusCheckRollup',
        );
      p = await settleConflict(JSON.parse(view()), view);
      if (p.state === 'OPEN') q = queueOf(pr);
      failures.view = 0;
    } catch (e) {
      ghFailed(pr, e, 'view');
      wait(pr, false);
      continue;
    }
    if (p.state === 'MERGED') {
      console.log(`#${pr}: merged`);
      await tidy(pr, p.headRefOid);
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
    // F-141-T01: only on the head --expect named, or on this run's own update-branch merge of it
    if (!expectedHead(pr, p.headRefOid)) {
      console.log(`#${pr}: its head ${p.headRefOid.slice(0, 7)} is not the one --expect named; not merging it`);
      process.exit(6);
    }
    // a PR already in the queue (queued by an earlier run or a person) is only watched, never queued again
    if (q.isInMergeQueue) queued.add(pr);
    if (queued.has(pr)) {
      // outside the queue counts when seen twice in a row: just after queuing, GitHub can still report it outside
      if (q.isInMergeQueue) {
        leftQueue.delete(pr);
        // F-173-T42: GitHub merges it without asking again, so the merge check is asked while it waits in the queue
        const [, why] = [...(await refusals([{ pr, head: p.headRefOid, base: p.baseRefName }]))][0] ?? [];
        if (why) {
          console.log(`#${pr}: ${takeOut(q)}: ${why}${notLanded()}`);
          process.exit(6);
        }
      } else if (leftQueue.has(pr)) {
        console.log(`#${pr}: left the merge queue without merging (its merge-group checks failed, or it was removed)`);
        process.exit(4);
      } else leftQueue.add(pr);
      wait(pr, true);
      continue;
    }
    const checks = p.statusCheckRollup ?? [];
    const failed = checks.filter((c) => outcome(c) === 'fail').map((c) => c.name || c.context);
    // a superseded run waits as a pending one does, its rounds counted below (review of #583)
    const stale =
      failed.length > 0 &&
      superseded(
        checks.filter((c) => outcome(c) === 'fail'),
        p.headRefOid,
      );
    if (stale)
      sayingSuperseded(
        pr,
        checks.filter((c) => outcome(c) === 'fail'),
      );
    // a failure counts when seen twice on the same commit: just after a push, GitHub can still report the last run
    if (!stale && failed.length && failedAt.get(pr) === p.headRefOid) {
      const failing = checks.filter((c) => outcome(c) === 'fail');
      // just after a rerun GitHub can still show the job it replaced: wait for the new one (review of #386)
      if (failing.every((c) => c.detailsUrl && rerun.get(`${pr}\0${failed[failing.indexOf(c)]}`) === c.detailsUrl)) {
        wait(pr, true);
        continue;
      }
      const runs = failed.some((name) => rerun.has(`${pr}\0${name}`)) ? null : unstartedRuns(failing);
      if (runs) {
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
          console.log(`#${pr}: ${name} ${rerunWhy(failing[i])}; rerunning it once`);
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
    if (!stale && failed.length) {
      failedAt.set(pr, p.headRefOid);
      wait(pr, false);
      continue;
    }
    failedAt.delete(pr);
    const pending = !checks.length || checks.some((c) => outcome(c) !== 'pass');
    // counted per head: a push restarts the checks, so it restarts the count (review of #371)
    const last = pendingRounds.get(pr);
    const rounds = pending ? (last?.head === p.headRefOid ? last.rounds + counts : 1) : 0;
    pendingRounds.set(pr, { head: p.headRefOid, rounds });
    if (rounds >= PENDING_ROUNDS && counts) {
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
          const n = waitedOn.has(pr) ? waitedOn.get(pr) + counts : 1;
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
        let behind, baseHead;
        try {
          ({ behind, baseHead } = behindBy(p.baseRefName, p.headRefOid));
          failures.compare = 0;
        } catch (e) {
          ghFailed(pr, e, 'compare');
          wait(pr, false);
          continue;
        }
        // a train of its own: only from the lander's watch in a checkout, and never for a fork's PR (review of #678)
        const canTrain = isWatch && inCheckout && p.isCrossRepository === false;
        await checkOf(p.baseRefName); // settings that cannot be read stop the run first
        const why = trainHeads.length ? '' : needsFullRun(pr, p, behind > 0 && canTrain);
        if (why) {
          const how = canTrain
            ? 'so it gets a train of its own'
            : isWatch && inCheckout
              ? `and it is ${FORK}: not merged`
              : 'in a train: run the lander in a checkout, without --one';
          console.log(`#${pr}: ${why}; it needs one full run before it merges, ${how}${notLanded()}`);
          process.exit(NEEDS_FULL_RUN);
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
            ownUpdates.set(String(pr), { from: p.headRefOid, base: baseHead });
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
              const m = JSON.parse(gh('pr', 'view', n, '--json', MEMBER));
              if (m.state !== 'OPEN') return `#${n}: ${m.state.toLowerCase()} during train #${pr}`;
              if (m.isDraft) return `#${n}: made a draft during train #${pr}`;
              if (m.headRefOid !== head) return `#${n}: a new head was pushed during train #${pr}`;
              const why = trainUnchecked.includes(n) ? uncheckedProblem(m, outcome) : '';
              return why && `#${n}: ${why} during train #${pr}`;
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
      const asked = trainHeads.length ? trainHeads : [[pr, p.headRefOid]];
      const no = await refusals(asked.map(([n, head]) => ({ pr: n, head, base: p.baseRefName })));
      if (no.size) {
        for (const [n, why] of no) console.log(`#${n}: not merged: ${why}${notLanded()}`);
        process.exit(6);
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
        await tidy(pr, p.headRefOid);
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
  await nextRound(prs);
}
console.log('all done');
