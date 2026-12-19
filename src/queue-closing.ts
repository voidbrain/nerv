/**
 * F-185-T37: NERV closes a finished batch itself. The report is written from the queue's own data (steps, PRs, failed
 * jobs, the sweep proposal); the sweep is recorded from the proposal. Pure; the supervisor reads the evidence and
 * writes the result. Plain TypeScript.
 */
import { queueName } from './queue-runs.ts';
import type { QueueBatch } from './queue-store.ts';
import type { StepEvidence, SweepItem } from './queue-sweep.ts';

/** A job of the batch that failed, with its cause in words. */
export interface ClosingFailure {
  step: string;
  cause: string;
}

/** A skip note that names an owner action or an open owner question. */
const OWNER_NOTE = /owner|🧑|decision|question/i;

function prState(ev: StepEvidence | undefined): string | null {
  return ev && typeof ev.pr === 'object' && ev.pr ? ev.pr.state : null;
}

/** The batch report from queue state: the four headings, in order. */
export function closingReport(
  queue: number,
  b: QueueBatch,
  evidence: ReadonlyMap<string, StepEvidence>,
  failures: readonly ClosingFailure[],
  sweepNote: string,
  items: readonly SweepItem[] = [],
): string {
  const landed: string[] = [];
  const review: string[] = [];
  const waiting: string[] = [];
  const carried: string[] = [];
  for (const s of b.steps) {
    if (s.state === 'done') {
      const state = prState(evidence.get(s.step));
      const line = `${s.step}${s.pr ? ` · #${s.pr}` : ''}`;
      if (state === 'MERGED') landed.push(`- ${line} merged`);
      else review.push(`- ${line} in review${state && state !== 'OPEN' ? ` (${state.toLowerCase()})` : ''}`);
    } else if (s.state === 'skipped') {
      const note = s.note?.trim() || 'no reason given';
      if (OWNER_NOTE.test(note)) waiting.push(`- ${s.step}: ${note}`);
      else carried.push(`${s.step} (${note})`);
    }
  }
  for (const i of items)
    if (i.verdict === 'keep') waiting.push(`- ${i.step}: stays implemented until checked: ${i.reason}`);
  const none = (lines: string[]) => (lines.length ? lines : ['- none']);
  return [
    `${queueName(queue)}, batch ${b.batch}: closed by NERV from the queue's own data.`,
    '',
    'Landed',
    ...none([...landed, ...review]),
    '',
    'Failed',
    ...none(failures.map((f) => `- ${f.step}: ${f.cause}`)),
    '',
    'Waiting on the owner',
    ...none(waiting),
    '',
    'Next batch',
    `- ${sweepNote}`,
    carried.length
      ? `- The next batch freezes by itself; skipped steps go first: ${carried.join('; ')}.`
      : '- The next batch freezes by itself from the work graph.',
  ].join('\n');
}

/** The sweep NERV can record itself: nothing to close, or the proposal's closable steps listed for the owner. */
export function closingSweep(items: readonly SweepItem[]): { state: 'skipped'; note: string } {
  const close = items.filter((i) => i.verdict === 'close');
  return {
    state: 'skipped',
    note: close.length
      ? `sweep: ${close.length} to close (${close.map((i) => i.step).join(', ')}); no records PR opened`
      : 'sweep: nothing to close',
  };
}
