/** F-192-T04: the review jobs joined to NERV: its database, the owner's projects, his Claude subscription, his inbox. */
import { spawn } from 'node:child_process';
import { allowanceReadings } from './agy-usage.ts';
import { reviewRoom } from './at-work.ts';
import { beginUsage, finishUsage } from './coding-usage.ts';
import { readConfig } from './config.ts';
import { CoordinatorAuthorityError } from './coordinator-authority.ts';
import { activeDrain } from './eva-jobs.ts';
import { githubLimit } from './github-limit.ts';
import { ghAsync } from './flaky-rerun.ts';
import { REVIEW_EVERY_MS, ReviewJobs } from './review-jobs.ts';
import { review } from './review-run.ts';
import { underTestRunner } from './slicer.ts';
import type { Store } from './store.ts';
import { subscriptionHeld } from './subscription-route.ts';
import { gitCommandEnv } from './tool-path.ts';
import { workUsageStore } from './usage-allowance.ts';
import { windowUse } from './window-hold.ts';
import { repoJobs } from './job-neighbours.ts';
import { later, rounds } from './watch-rounds.ts';
import { countGh } from './github-spend.ts';

/** `gh pr comment` with the text on its standard input: no word of it is an argument. */
function comment(repo: string, pr: number, body: string): Promise<void> {
  const env = gitCommandEnv();
  delete env.GH_REPO;
  delete env.GH_HOST;
  return new Promise((done, fail) => {
    const args = ['pr', 'comment', String(pr), '--repo', `voidbrain/${repo}`, '--body-file', '-'];
    countGh('reviews', args);
    const child = spawn('gh', args, { env, stdio: ['pipe', 'ignore', 'ignore'], timeout: 30_000 });
    child.once('error', () => fail(new Error('gh did not start')));
    child.once('close', (code) => (code === 0 ? done() : fail(new Error(`gh ended with code ${code ?? 'signal'}`))));
    child.stdin.on('error', () => undefined); // it ended: `close` says so
    child.stdin.end(body);
  });
}

/** Looks now and every few minutes. Returns its stop, which ends every reader. */
export function startReviews(store: Store): () => void {
  const home = store.home;
  // A test's NERV must not ask the real GitHub about its invented projects, or start a real reader.
  if (!home || underTestRunner()) return () => undefined;
  const jobs = new ReviewJobs({
    reviews: store.prThreads.reviews,
    gh: (args) => ghAsync(args, 'reviews'),
    comment,
    repos: () => readConfig(home).codingRepos ?? [],
    ranOn: (jobId) =>
      (
        store.db.prepare('SELECT DISTINCT model FROM coding_runs WHERE job_id=?').all(jobId) as {
          model: string | null;
        }[]
      ).map((r) => r.model),
    running: (repo) => repoJobs(store.db, repo).map((r) => r.job),
    read: review,
    room: (repo, pr, now) => reviewRoom(store.db, repo, pr, now),
    held: (now) =>
      activeDrain(store.db)
        ? 'NERV waits for an update'
        : subscriptionHeld(allowanceReadings(home), now.getTime())
          ? "the Claude subscription's limit is nearly used up"
          : null,
    unreadable: (now) => windowUse('claude', allowanceReadings(home), now.getTime()).state === 'unread',
    off: () => {
      if (readConfig(home).autoReview === false) return 'reviews are switched off (config autoReview)';
      try {
        store.assertActiveCoordinator();
      } catch (e) {
        if (e instanceof CoordinatorAuthorityError) return 'another base is the active one'; // only the main one reviews
        throw e;
      }
      return null;
    },
    barred: async () => ((await githubLimit.spare()) ? null : "GitHub's hourly limit is nearly used up"),
    notify: (message, level) => store.addBrief(message, new Date(), undefined, { level }),
    language: () => (readConfig(home).language === 'it' ? 'it' : 'en'),
    spent: async (row, usage, outcome) => {
      const meta = {
        runId: row.reader ?? String(row.id),
        repository: row.repo,
        agent: 'claude',
        activity: 'review',
      } as const;
      await finishUsage(await beginUsage(workUsageStore(), { ...meta, model: row.model ?? undefined }), usage, outcome);
    },
  });
  const now = later('Reviews', () => jobs.tick(), 0);
  const timer = rounds('Reviews', () => jobs.tick(), REVIEW_EVERY_MS);
  return () => {
    clearTimeout(now);
    clearInterval(timer);
    jobs.stop();
  };
}
