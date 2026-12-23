// B-568: a test's way to enrol bases. It is setup, and the signed records can take a slow Windows machine longer than
// the service's 5 s for one call to its scheduler process, so only this call gets more time.
import type { SignedRecord } from '../../src/kaji.ts';
import type { Runtime } from '../../src/runtime.ts';

const ENROL_MS = 60_000;

/** What of a Runtime the enrolment needs. */
export interface Enrolling {
  nervous: Pick<Runtime['nervous'], 'call'>;
  kaji: Pick<Runtime['kaji'], 'add'>;
}

/** `runtime.kaji.add(records)`, its listeners included, without the 5 s limit. */
export async function enrolBases(runtime: Enrolling, records: SignedRecord[]): Promise<number> {
  const { nervous } = runtime;
  const call = nervous.call;
  nervous.call = (method, params, timeoutMs) =>
    call.call(nervous, method, params, method === 'kaji.add' ? ENROL_MS : timeoutMs);
  try {
    return await runtime.kaji.add(records);
  } finally {
    nervous.call = call;
  }
}
