import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { pushBranchAndOpenPr, pushedFiles, type CodingJobPrOpener, type CodingJobPushRequest } from './coding-job.ts';
import { keepsSharedConfigIn, sharedConfigHomes } from './shared-git-config.ts';
import { OutcomeUnknown, PR_LIMITS, type ActionLine } from './executors.ts';
import { prReviewClass } from './review-class.ts';
import { StartedElsewhere } from './action-line.ts';
import {
  openAreaEditPrs,
  openNewRecordPr,
  openNotesPrs,
  openPositionsPr,
  openReorderPr,
  openRunnerPrs,
} from './solution-order-job.ts';

/**
 * B-436-T03: what pushes a branch and opens its PR. Each waits for git and gh, seconds to minutes, so it runs on a
 * worker thread and the nervous process answers every other call meanwhile. The functions are the same ones, with the
 * same environment, arguments and hook rules.
 */
const OPENERS = {
  'coding.push_pr': (request: CodingJobPushRequest, opener?: CodingJobPrOpener) => {
    const pushed = pushBranchAndOpenPr({ ...request, ...draftUntilRead(request) }, opener);
    let files: ReturnType<typeof pushedFiles> = null;
    try {
      files = pushedFiles(request, pushed);
    } catch (e) {
      console.error(`Pushed files not read: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { pushed, files };
  },
  'solution.reorder_pr': (options: Omit<Parameters<typeof openReorderPr>[0], 'opener'>, opener?: CodingJobPrOpener) =>
    openReorderPr({ ...options, opener }),
  'solution.positions_pr': (
    options: Omit<Parameters<typeof openPositionsPr>[0], 'opener'>,
    opener?: CodingJobPrOpener,
  ) => openPositionsPr({ ...options, opener }),
  'solution.area_edit_pr': (
    options: Omit<Parameters<typeof openAreaEditPrs>[0], 'opener'>,
    opener?: CodingJobPrOpener,
  ) => openAreaEditPrs({ ...options, opener }),
  'solution.notes_pr': (options: Omit<Parameters<typeof openNotesPrs>[0], 'opener'>, opener?: CodingJobPrOpener) =>
    openNotesPrs({ ...options, opener }),
  'solution.runner_pr': (options: Omit<Parameters<typeof openRunnerPrs>[0], 'opener'>, opener?: CodingJobPrOpener) =>
    openRunnerPrs({ ...options, opener }),
  'solution.new_record_pr': (
    options: Omit<Parameters<typeof openNewRecordPr>[0], 'opener'>,
    opener?: CodingJobPrOpener,
  ) => openNewRecordPr({ ...options, opener }),
};
type Openers = typeof OPENERS;

/** F-192-T04: a job's new PR is a draft until NERV's reader approves it, unless its class needs no review to land. */
function draftUntilRead(request: CodingJobPushRequest): { draft?: true } {
  if (request.existingPrUrl !== undefined || !request.branch.trim().startsWith('coding/')) return {};
  const at = { remote: request.remote?.trim() || 'origin', head: request.head.trim() };
  return ['design', 'security'].includes(prReviewClass(pushedFiles(request, at))) ? { draft: true } : {};
}

interface PrWorkerInput {
  readonly nervPrWorker: true;
  readonly tool: keyof Openers;
  readonly options: unknown;
  /** Where the shared config of before the running jobs is kept (F-239-T02): this thread has none of its own. */
  readonly homes: readonly string[];
}
type PrWorkerReply = { readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly error: string };

/** One at a time, as when they ran on the event loop: two never meet in one repository. */
let last: Promise<unknown> = Promise.resolve();

/**
 * Opens the PR and hands its result to `then`. With an injected `opener` (a function cannot go to another thread) it
 * runs and answers at once.
 */
export function openPr<K extends keyof Openers, T>(
  tool: K,
  options: Parameters<Openers[K]>[0],
  opener: CodingJobPrOpener | undefined,
  line: ActionLine | undefined,
  then: (result: ReturnType<Openers[K]>) => T,
  limits = PR_LIMITS,
): T | Promise<T> {
  if (opener) {
    const open = OPENERS[tool] as (o: typeof options, opener: CodingJobPrOpener) => ReturnType<Openers[K]>;
    return then(open(options, opener));
  }
  const { waitMs, runMs } = limits;
  return new Promise<T>((done, fail) => {
    const notStarted = (why: string) => fail(new Error(`Not started: ${why}. Nothing was sent; ask again.`));
    /** An error here is as a stop: it never starts, and the PRs behind it go on. */
    const mayStart = () => {
      try {
        return line ? line.leave() : true;
      } catch (e) {
        if (e instanceof StartedElsewhere) fail(e);
        console.error(`${tool}: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    };
    let gaveUp = false;
    // A minute more than it may wait: its approval lasts until then for whoever reads the grant.
    line?.wait(waitMs + 60_000);
    const waiting = setTimeout(() => {
      gaveUp = true;
      notStarted('the PRs approved before this one are still being opened');
    }, waitMs);
    last = last.then(async () => {
      if (gaveUp) return;
      clearTimeout(waiting);
      if (!mayStart()) return notStarted('it was stopped while it waited for the PRs before it');
      let over = false;
      const branch = (options as { branch?: string }).branch;
      const running = setTimeout(() => {
        over = true;
        fail(
          new OutcomeUnknown(
            `${tool} did not finish in time: outcome unknown${branch ? `, branch ${branch}` : ''}. Look at the open PRs on GitHub before you ask again.`,
          ),
        );
      }, runMs);
      // The next one starts when this one really ended, also after its time is over.
      try {
        const result = then((await inWorker(tool, options)) as ReturnType<Openers[K]>);
        if (over) line?.late({ result });
        else done(result);
      } catch (e) {
        if (over) line?.late({ error: e instanceof Error ? e.message : String(e) });
        else fail(e as Error);
      } finally {
        clearTimeout(running);
      }
    });
  });
}

function inWorker(tool: keyof Openers, options: unknown): Promise<unknown> {
  return workerAnswer(
    tool,
    new Worker(new URL('./pr-worker.ts', import.meta.url), {
      execArgv: [],
      workerData: { nervPrWorker: true, tool, options, homes: sharedConfigHomes() } satisfies PrWorkerInput,
    }),
  );
}

/** What the worker answered. */
export function workerAnswer(tool: string, worker: Worker): Promise<unknown> {
  return new Promise((done, fail) => {
    worker.once('message', (reply: PrWorkerReply) => (reply.ok ? done(reply.result) : fail(new Error(reply.error))));
    // It may have pushed before it broke, so no crash is a known failure.
    const died = (why: string) =>
      fail(
        new OutcomeUnknown(
          `${tool} stopped before it answered (${why}): outcome unknown. Look at the open PRs on GitHub before you ask again.`,
        ),
      );
    worker.once('error', (e) => died(e instanceof Error ? e.message : String(e)));
    worker.once('exit', (code) => died(`code ${code}`));
  });
}

if (!isMainThread && (workerData as Partial<PrWorkerInput> | null)?.nervPrWorker === true) {
  const { tool, options, homes } = workerData as PrWorkerInput;
  for (const home of homes) keepsSharedConfigIn(home);
  let reply: PrWorkerReply;
  try {
    reply = { ok: true, result: (OPENERS[tool] as (o: unknown) => unknown)(options) };
  } catch (e) {
    reply = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  parentPort!.postMessage(reply);
}
