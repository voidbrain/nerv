import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import {
  proposeAreaEditFromOrigin,
  proposeFromOrigin,
  proposeNewRecordFromOrigin,
  proposeNotesFromOrigin,
  proposePositionsFromOrigin,
  showPositionsFromOrigin,
} from './solution-order-job.ts';

const JOBS = {
  proposeAreaEditFromOrigin,
  proposeFromOrigin,
  proposeNewRecordFromOrigin,
  proposeNotesFromOrigin,
  proposePositionsFromOrigin,
  showPositionsFromOrigin,
};
type Jobs = typeof JOBS;
type Opts<K extends keyof Jobs> = Parameters<Jobs[K]>[0];
type Result<K extends keyof Jobs> = ReturnType<Jobs[K]>;
type Outcome = { ok: true; value: unknown } | { ok: false; message: string };

// Only a thread started here has a job: another worker may load this file too.
const call = isMainThread
  ? undefined
  : (workerData as { offLoop?: { name: keyof Jobs; options: never } } | null)?.offLoop;
if (call) {
  const post = (outcome: Outcome) => parentPort?.postMessage(outcome);
  try {
    post({ ok: true, value: JOBS[call.name](call.options) });
  } catch (e) {
    post({ ok: false, message: e instanceof Error ? e.message : String(e) });
  }
}

const noop = () => undefined;
let tail: Promise<void> = Promise.resolve();

function runOne<K extends keyof Jobs>(name: K, options: Opts<K>): Promise<Result<K>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { offLoop: { name, options } }, execArgv: [] });
    let settled = false;
    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      void worker.terminate().then(outcome, outcome);
    };
    worker.once('message', (msg: Outcome) => {
      finish(() => {
        if (msg.ok) resolve(msg.value as Result<K>);
        else reject(new Error(msg.message));
      });
    });
    worker.once('error', (err) => {
      finish(() => reject(new Error(err.message)));
    });
    worker.once('exit', (code) => {
      finish(() => reject(new Error(`Worker exited with code ${code}`)));
    });
  });
}

/**
 * B-436-T14: runs one of these jobs, which fetch origin and wait for it, on a thread of its own, so that the service
 * answers meanwhile. One at a time: two fetches of one checkout would lock each other out.
 */
export function offLoop<K extends keyof Jobs>(name: K, options: Opts<K>): Promise<Result<K>> {
  const run = tail.then(() => runOne(name, options));
  tail = run.then(noop, noop);
  return run;
}
