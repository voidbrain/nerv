/**
 * F-174-T04, F-174-T13: reads of the owner's folders in a process that ends with them. macOS holds a read while it asks
 * the owner, a dead disk for ever; in the service that would hold one of the few threads that read for all of it.
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { killChild } from './kill-child.ts';

/** How long the process may take to start, on a busy machine. */
const START_MS = 3000;

export class NoAnswer extends Error {}
/** Waits at most this long. */
export async function within<T>(ms: number, read: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const gaveUp = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new NoAnswer()), ms);
  });
  return Promise.race([read, gaveUp]).finally(() => clearTimeout(timer));
}

export interface ApartOptions {
  /** How long the work itself may take. */
  ms: number;
  threads: number;
  execArgv?: string[];
  /** Ends the process: nobody waits for the answer any more. */
  signal?: AbortSignal;
}
/**
 * Asks `answerApart` in the file `url`. The process is killed once it answered; `gone` is when it has really ended, which
 * a dead disk can put off.
 */
export function askApart<T>(
  url: string,
  flag: string,
  request: object,
  { ms, threads, execArgv = [], signal }: ApartOptions,
): { answer: Promise<T>; gone: Promise<void> } {
  const child = fork(fileURLToPath(url), [flag], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    execArgv,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, UV_THREADPOOL_SIZE: String(Math.min(1024, threads)) },
  });
  const gone = new Promise<void>((done) => {
    child.once('exit', () => done());
    child.once('error', () => done());
  });
  const heard = new Promise<T>((done, fail) => {
    child.once('message', (answer) => done(answer as T));
    child.once('error', fail);
    child.once('exit', () => fail(new Error('The process ended early.')));
  });
  const end = () => killChild(child, 'SIGKILL');
  try {
    child.send(request, () => {});
  } catch (e) {
    // It would wait for its question for ever. The refusal is thrown below: nobody reads this answer any more.
    heard.catch(() => {});
    end();
    throw e;
  }
  if (signal?.aborted) end();
  signal?.addEventListener('abort', end, { once: true });
  void gone.then(() => signal?.removeEventListener('abort', end));
  return { answer: within(ms + START_MS, heard).finally(end), gone };
}

/** The other side: answers the one request when this process was started with `flag`. */
export function answerApart<R>(flag: string, answer: (request: R) => Promise<object>): void {
  if (process.argv[2] !== flag) return;
  // An ordinary exit would wait for a read that is held.
  process.once('disconnect', () => process.kill(process.pid, 'SIGKILL'));
  process.once('message', async (request) => process.send!(await answer(request as R)));
}
