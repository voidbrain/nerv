import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { pushBranchAndOpenPr, pushedFiles, type CodingJobPrOpener, type CodingJobPushRequest } from './coding-job.ts';
import { PR_LIMITS } from './executors.ts';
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
    const pushed = pushBranchAndOpenPr(request, opener);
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
interface PrWorkerInput {
  readonly nervPrWorker: true;
  readonly tool: keyof Openers;
  readonly options: unknown;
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
  then: (result: ReturnType<Openers[K]>) => T,
  limits = PR_LIMITS,
): T | Promise<T> {
  if (opener) {
    const open = OPENERS[tool] as (o: typeof options, opener: CodingJobPrOpener) => ReturnType<Openers[K]>;
    return then(open(options, opener));
  }
  return inLine(tool, options, limits).then((result) => then(result as ReturnType<Openers[K]>));
}

function inLine(tool: keyof Openers, options: unknown, limits: typeof PR_LIMITS): Promise<unknown> {
  return new Promise((done, fail) => {
    let gaveUp = false;
    let timer = setTimeout(() => {
      gaveUp = true;
      fail(
        new Error('Not started: the PRs approved before this one are still being opened. Nothing was sent; ask again.'),
      );
    }, limits.waitMs);
    last = last.then(async () => {
      if (gaveUp) return;
      clearTimeout(timer);
      const branch = (options as { branch?: string }).branch;
      timer = setTimeout(
        () =>
          fail(
            new Error(
              `${tool} did not finish in time: outcome unknown${branch ? `, branch ${branch}` : ''}. Look at the open PRs on GitHub before you ask again.`,
            ),
          ),
        limits.runMs,
      );
      // The next one starts when this one really ended, also after its time is over.
      await inWorker(tool, options).then(done, fail);
      clearTimeout(timer);
    });
  });
}

function inWorker(tool: keyof Openers, options: unknown): Promise<unknown> {
  return new Promise((done, fail) => {
    const worker = new Worker(new URL('./pr-worker.ts', import.meta.url), {
      execArgv: [],
      workerData: { nervPrWorker: true, tool, options } satisfies PrWorkerInput,
    });
    worker.once('message', (reply: PrWorkerReply) => (reply.ok ? done(reply.result) : fail(new Error(reply.error))));
    worker.once('error', fail);
    worker.once('exit', (code) =>
      fail(
        new Error(
          `${tool} stopped before it answered (code ${code}): outcome unknown. Look at the open PRs on GitHub before you ask again.`,
        ),
      ),
    );
  });
}

if (!isMainThread && (workerData as Partial<PrWorkerInput> | null)?.nervPrWorker === true) {
  const { tool, options } = workerData as PrWorkerInput;
  let reply: PrWorkerReply;
  try {
    reply = { ok: true, result: (OPENERS[tool] as (o: unknown) => unknown)(options) };
  } catch (e) {
    reply = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  parentPort!.postMessage(reply);
}
