/**
 * B-666: what becomes of a queue's step whose job ended and left it open: done from the pull request of the job's
 * branch, said once, or left out when none came in time; and a pull request that comes after that is still linked.
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { endedWords, justEnded, livePr, toLeave } from './ended-job.ts';
import type { WorkGraphNode } from './live-index.ts';
import type { NoticeLevel } from './notice-level.ts';
import type { QueueJob } from './queue-grants.ts';
import { queueName } from './queue-runs.ts';
import type { QueueStore } from './queue-store.ts';
import { toVerify } from './step-state.ts';

type Words = (typeof endedWords)[keyof typeof endedWords];
type BranchPrs = (repo: string, branch: string) => Promise<readonly number[]>;
type Say = (message: string, level: NoticeLevel, undo: () => void) => void;

/** A step left out is asked for its late pull request this often, for this long. */
const LOOK_MS = 30 * 60_000;
const KEEP_MS = 7 * 86_400_000;

/** One step of the batch whose last job ended; true when it was left out. Nothing is decided while gh does not answer. */
export async function settleEnded(o: {
  store: QueueStore;
  words: Words;
  queue: number;
  step: string;
  last: QueueJob;
  /** The time for its pull request is over. */
  over: boolean;
  now: Date;
  graph: () => Promise<readonly WorkGraphNode[] | null>;
  branchPrs: BranchPrs | undefined;
  say: Say;
  sayOfJob: (message: string, level: NoticeLevel, still: () => boolean) => void;
}): Promise<boolean> {
  const { store, words, queue, step, last, now } = o;
  const nodes = await o.graph();
  const node = nodes?.find((n) => n.id === step);
  const leave = o.over && !!nodes && toLeave(step, nodes);
  // Before a step is left out its branch is looked at once more, also when it was looked at before.
  if (!leave && last.notified !== null && !justEnded(last.ended, now)) return false;
  let own: readonly number[] = [];
  try {
    // B-441-T11: an open or merged PR of the job's own branch marks it done; a reopened step's older PR never does.
    if (node) own = (await o.branchPrs?.(node.repo, `coding/${last.jobId}`)) ?? [];
  } catch {
    return false; // B-441-T17: gh did not answer: the next pass checks again
  }
  const first = store.grants.markNotified(last.jobId, now);
  const pr = livePr(own, node?.prs);
  const is = (state: string) => () =>
    store.current(queue)?.steps.some((e) => e.step === step && e.state === state) ?? false;
  if (pr) {
    const line = words.fromPr(queueName(queue), step, pr);
    store.progress(queue, step, { state: 'done', pr, note: line }, now, nodes ?? undefined);
    o.say(line, 'debug', () => {});
  } else if (leave) {
    const note = words.letGo(last.jobId);
    store.progress(queue, step, { state: 'skipped', note }, now, nodes);
    if (first) o.sayOfJob(`${queueName(queue)}: ${step}: ${note}`, 'info', is('skipped'));
    return true;
  } else if (first) {
    const said =
      node && toVerify(node) ? `${queueName(queue)}: ${words.look(step)}` : words.unreported(queueName(queue), step);
    o.sayOfJob(said, 'info', is('open'));
  }
  return false;
}

/** The steps left out, in any batch: a pull request of the job's branch that came since is linked to its step. */
export class LatePrs {
  private readonly looked = new Map<string, number>();

  async pass(db: DatabaseSync, branchPrs: BranchPrs | undefined, words: Words, now: Date, say: Say): Promise<void> {
    if (!branchPrs) return;
    const rows = db
      .prepare(
        'SELECT s.queue, s.batch, s.step, s.note, j.job_id AS jobId FROM queue_steps s JOIN queue_jobs j ' +
          'ON j.queue = s.queue AND j.batch = s.batch AND j.step = s.step ' +
          "WHERE s.state = 'skipped' AND j.state = 'ended' AND s.updated >= ? AND NOT EXISTS " +
          '(SELECT 1 FROM queue_steps l WHERE l.step = s.step AND l.updated > s.updated)',
      )
      .all(new Date(now.getTime() - KEEP_MS).toISOString()) as {
      queue: number;
      batch: number;
      step: string;
      note: string | null;
      jobId: string;
    }[];
    for (const { queue, batch, step, note, jobId } of rows) {
      // Only what NERV itself left out for want of a pull request, in either language.
      if (!Object.values(endedWords).some((w) => w.letGo(jobId) === note)) continue;
      if (now.getTime() - (this.looked.get(jobId) ?? 0) < LOOK_MS) continue;
      this.looked.set(jobId, now.getTime());
      let pr: number | undefined;
      try {
        pr = (await branchPrs(step.slice(0, step.indexOf(':')), `coding/${jobId}`))[0];
      } catch {
        continue; // gh did not answer: asked again later
      }
      if (pr === undefined) continue;
      const line = words.fromPr(queueName(queue), step, pr);
      db.prepare(
        "UPDATE queue_steps SET state = 'done', pr = ?, note = ?, updated = ? " +
          "WHERE queue = ? AND batch = ? AND step = ? AND state = 'skipped'",
      ).run(pr, line, now.toISOString(), queue, batch, step);
      say(line, 'debug', () => {});
    }
  }
}
