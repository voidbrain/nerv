#!/usr/bin/env node
// Merge each listed PR as soon as every check on it has passed and GitHub says it can merge; stop on the first
// conflict or failing check, so a person (or the agent) looks before anything else happens. What the agent may merge
// on its own is in AGENTS.md ("What the agent does on its own"). Needs a logged-in `gh`.
//
//   node tools/merge-when-green.mjs 12 13 [--every 60]
//
// Exit 0: every PR merged (before or during the run). 1: GitHub did not answer ten times in a row. 2: one conflicts with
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
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';

const args = process.argv.slice(2);
const at = args.indexOf('--every'),
  every = at >= 0 && Number.isFinite(Number(args[at + 1])) ? Number(args[at + 1]) : 60;
let prs = args.filter((a, i) => /^\d+$/.test(a) && args[i - 1] !== '--every');
if (!prs.length) {
  console.error('usage: node tools/merge-when-green.mjs <PR number>... [--every seconds]');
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
const queued = new Set(),
  leftQueue = new Set();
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
for (;;) {
  const left = [];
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
      left.push(pr);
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
      left.push(pr);
      continue;
    }
    const checks = p.statusCheckRollup ?? [];
    const failed = checks.filter((c) => outcome(c) === 'fail').map((c) => c.name || c.context);
    // a failure counts when seen twice on the same commit: just after a push, GitHub can still report the last run
    if (failed.length && failedAt.get(pr) === p.headRefOid) {
      const failing = checks.filter((c) => outcome(c) === 'fail');
      // just after a rerun GitHub can still show the job it replaced: wait for the new one (review of #386)
      if (failing.every((c) => c.detailsUrl && rerun.get(`${pr}\0${failed[failing.indexOf(c)]}`) === c.detailsUrl)) {
        left.push(pr);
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
        left.push(pr);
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
      left.push(pr);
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
          left.push(pr);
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
          left.push(pr);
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
          left.push(pr);
          continue;
        }
      }
      try {
        if (q.isMergeQueueEnabled) {
          gh('pr', 'merge', pr, '--match-head-commit', p.headRefOid);
          queued.add(pr);
          console.log(`#${pr}: queued`);
          left.push(pr);
          continue;
        }
        gh('pr', 'merge', pr, '--merge', '--delete-branch', '--match-head-commit', p.headRefOid);
        console.log(`#${pr}: merged`);
        continue;
      } catch {
        /* not yet: retry */
      }
    }
    left.push(pr);
  }
  prs = left;
  roundIncident = undefined;
  if (!prs.length) break;
  await new Promise((r) => setTimeout(r, every * 1000));
}
console.log('all done');
