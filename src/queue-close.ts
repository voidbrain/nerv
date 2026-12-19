/**
 * F-185-T37: NERV closes a finished batch by itself. When every step is done or skipped and no agent runs it, the
 * report is written from the queue's own data (merged PRs, failed jobs, skip notes, the sweep proposal) and the sweep is
 * settled, so the freeze gate opens with no session. Pure; the supervisor reads the evidence and writes the result.
 * Plain TypeScript.
 */
import { queueName } from './queue-runs.ts';
import type { QueueJob } from './queue-grants.ts';
import type { QueueBatch } from './queue-store.ts';
import type { StepEvidence, SweepItem } from './queue-sweep.ts';

/** A skip note that names something only the owner can do or decide. */
const OWNER_NOTE =
  /owner|question|decision|decide|approv|purchase|hardware|device|phone|release|publish|real model|live service|another machine|scheduled/i;

export interface BatchClosing {
  /** The report text, with the four headings. */
  report: string;
  /** The sweep to record: closeable steps wait for the records-only PR; none: nothing to close. */
  close: SweepItem[];
  note: string;
}

const prOf = (s: { pr: number | null }) => (s.pr ? ` · #${s.pr}` : '');

/**
 * The batch's closing from its own data. Landed: done steps whose PR merged; a done step whose PR is open is "in review".
 * Failed: a step whose last job failed, with the cause. Waiting on the owner: skips whose note names an owner action,
 * and the steps the sweep keeps implemented for a check a merge cannot prove. Next batch: the freeze plan.
 */
export function closeBatch(
  b: QueueBatch,
  items: readonly SweepItem[],
  evidence: ReadonlyMap<string, StepEvidence>,
  jobs: readonly QueueJob[],
): BatchClosing {
  const landed: string[] = [];
  const failed: string[] = [];
  const waiting: string[] = [];
  const merged = (step: string) => {
    const pr = evidence.get(step)?.pr;
    return pr !== null && pr !== undefined && typeof pr !== 'string' && pr.state === 'MERGED';
  };
  for (const s of b.steps) {
    if (s.state === 'done')
      landed.push(
        `- ${s.step}${prOf(s)} · ${s.pr === null ? 'done, no PR named' : merged(s.step) ? 'merged' : 'in review'}`,
      );
    if (s.state === 'skipped') {
      const last = jobs.filter((j) => j.step === s.step).at(-1);
      const line = `- ${s.step} · skipped${s.note ? `: ${s.note}` : ''}`;
      if (s.note && OWNER_NOTE.test(s.note)) waiting.push(line);
      else if (last?.state === 'failed') failed.push(`${line} · job failed${last.cause ? ` (${last.cause})` : ''}`);
      else failed.push(line);
    }
    if (s.state === 'done') {
      const last = jobs.filter((j) => j.step === s.step).at(-1);
      if (last?.state === 'failed')
        failed.push(`- ${s.step} · last job failed (${last.cause ?? last.reason ?? 'unknown'})`);
    }
  }
  const close = items.filter((i) => i.verdict === 'close');
  for (const i of items)
    if (i.verdict === 'keep' && OWNER_NOTE.test(i.reason))
      waiting.push(`- ${i.step}${prOf(i)} · stays implemented: ${i.reason}`);
  const list = (lines: string[]) => (lines.length ? lines.join('\n') : '- none');
  const report = [
    `${queueName(b.queue)}, batch ${b.batch}: closed by NERV from the queue's own data.`,
    '',
    '## Landed',
    list(landed),
    '',
    '## Failed',
    list(failed),
    '',
    '## Waiting on the owner',
    list(waiting),
    '',
    '## Next batch',
    'The next batch freezes by itself now: a step needing judgement is listed above and does not hold it.',
  ].join('\n');
  const note = close.length
    ? `sweep proposal: close ${close.map((i) => i.step).join(', ')}; the records-only PR is not opened by NERV yet`
    : 'sweep: nothing to close';
  return { report, close, note };
}
