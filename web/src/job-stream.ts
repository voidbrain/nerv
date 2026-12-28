import { readOutputEvents } from '../../src/coding-job-output.ts';
import { SW_BYPASS, type Session } from './session.ts';
import { inNextPlace, JOB_STREAMS, pageLocks } from './stream-slots.ts';

/** A running job's stream that broke off is opened again after this long. */
const AGAIN_MS = 3000;

export interface JobStreamReader {
  /** Where the output goes on after a break. */
  offset(): number;
  /**
   * Why there is no stream now, if there is none: the service or the network did not give it, and it is asked again
   * (`refused`), or other NERV pages of this browser hold them all and it waits for one (`elsewhere`, B-641).
   */
  missing(why: '' | 'refused' | 'elsewhere'): void;
  event(e: { event: string; data: unknown }): void;
}

const hidden = (): boolean => typeof document !== 'undefined' && document.hidden;

/** Resolves once the page is visible, or nobody asks any more. */
function shown(signal: AbortSignal): Promise<void> {
  if (!hidden() || signal.aborted) return Promise.resolve();
  return new Promise((done) => {
    const look = () => {
      if (hidden() && !signal.aborted) return;
      document.removeEventListener('visibilitychange', look);
      signal.removeEventListener('abort', look);
      done();
    };
    document.addEventListener('visibilitychange', look);
    signal.addEventListener('abort', look);
  });
}

/** A signal that also ends when the page is hidden. */
function whileShown(signal: AbortSignal): { signal: AbortSignal; done: () => void } {
  const page = new AbortController();
  const end = () => page.abort();
  const look = () => hidden() && end();
  if (signal.aborted) end();
  signal.addEventListener('abort', end);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', look);
  return {
    signal: page.signal,
    done: () => {
      signal.removeEventListener('abort', end);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', look);
    },
  };
}

/**
 * F-216-T02: follows a job's own stream (its words, its actions, its end) from the start of what the service keeps, until
 * it ends, the service no longer keeps it, or `signal` stops it. A hidden page holds no stream (B-641).
 */
export async function followJob(
  session: Session,
  jobId: string,
  signal: AbortSignal,
  reader: JobStreamReader,
  locks = pageLocks(),
): Promise<void> {
  let over = false;
  const read = async (signal: AbortSignal): Promise<void> => {
    const response = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/output?after=${reader.offset()}`, {
      headers: { Authorization: 'Bearer ' + session.token(), ...SW_BYPASS },
      signal,
    });
    // A job the service no longer keeps has nothing more to say.
    if (response.status === 404) over = true;
    reader.missing(!response.ok && response.status !== 404 ? 'refused' : '');
    if (!response.ok || !response.body) return;
    const body = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    for (;;) {
      const next = await body.read();
      if (next.done || signal.aborted) return;
      const got = readOutputEvents(pending, decoder.decode(next.value, { stream: true }));
      pending = got.pending;
      for (const e of got.events) {
        if (e.event === 'end') over = true;
        reader.event(e);
      }
    }
  };
  while (!signal.aborted && !over) {
    await shown(signal);
    const page = whileShown(signal);
    try {
      await inNextPlace(
        JOB_STREAMS,
        page.signal,
        (on) => reader.missing(on ? 'elsewhere' : ''),
        () => read(page.signal),
        locks,
      );
    } catch {
      if (!page.signal.aborted) reader.missing('refused');
    } finally {
      page.done();
    }
    // Hidden, not broken: shown again it goes on at once.
    if (page.signal.aborted) continue;
    if (!over) await new Promise((done) => setTimeout(done, AGAIN_MS));
  }
}
