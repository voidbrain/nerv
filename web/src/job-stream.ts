import { readOutputEvents } from '../../src/coding-job-output.ts';
import { SW_BYPASS, type Session } from './session.ts';

/** A running job's stream that broke off is opened again after this long. */
const AGAIN_MS = 3000;

export interface JobStreamReader {
  /** Where the output goes on after a break. */
  offset(): number;
  /** Whether the service or the network did not give the stream; it is asked again. */
  refused(on: boolean): void;
  event(e: { event: string; data: unknown }): void;
}

/**
 * F-216-T02: follows a job's own stream (its words, its actions, its end) from the start of what the service keeps, until
 * it ends, the service no longer keeps it, or `signal` stops it.
 */
export async function followJob(
  session: Session,
  jobId: string,
  signal: AbortSignal,
  reader: JobStreamReader,
): Promise<void> {
  let over = false;
  const read = async (): Promise<void> => {
    const response = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/output?after=${reader.offset()}`, {
      headers: { Authorization: 'Bearer ' + session.token(), ...SW_BYPASS },
      signal,
    });
    // A job the service no longer keeps has nothing more to say.
    if (response.status === 404) over = true;
    reader.refused(!response.ok && response.status !== 404);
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
    try {
      await read();
    } catch {
      if (!signal.aborted) reader.refused(true);
    }
    if (!signal.aborted && !over) await new Promise((done) => setTimeout(done, AGAIN_MS));
  }
}
