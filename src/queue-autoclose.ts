// F-185-T37: NERV closes a finished batch by itself: the report from queue state and PR evidence, the sweep from
// sweepProposal, so the next batch freezes with no agent session. An agent-written closing is never replaced.
import { queueName } from './queue-runs.ts';
import type { QueueBatch, QueueStore } from './queue-store.ts';
import { sweepProposal, type StepEvidence } from './queue-sweep.ts';

/** A skip note that names an action only the owner can take. */
const OWNER_NOTE = /\b(owner|decision|approve|approval|question|purchase|hardware|secret)\b/i;

const line = (step: string, extra: string) => `- ${step}${extra ? ` · ${extra}` : ''}`;
const section = (heading: string, lines: string[]) => [heading, ...(lines.length ? lines : ['- none']), ''];

/** The batch report from its steps and what could be read of their PRs. Pure. */
export function autoReport(batch: QueueBatch, evidence: ReadonlyMap<string, StepEvidence>): string {
  const landed: string[] = [];
  const review: string[] = [];
  const failed: string[] = [];
  const waiting: string[] = [];
  for (const s of batch.steps) {
    const pr = s.pr === null ? '' : `#${s.pr}`;
    if (s.state === 'skipped') {
      (OWNER_NOTE.test(s.note ?? '') ? waiting : failed).push(line(s.step, s.note ?? 'skipped, no reason given'));
      continue;
    }
    const p = evidence.get(s.step)?.pr;
    if (typeof p === 'object' && p !== null && p.state === 'MERGED') landed.push(line(s.step, `${pr} merged`));
    else if (typeof p === 'object' && p !== null && p.state === 'CLOSED')
      failed.push(line(s.step, `${pr} closed without merging`));
    else review.push(line(s.step, pr ? `${pr} in review` : 'done, no PR named'));
  }
  return [
    `${queueName(batch.queue)}, batch ${batch.batch}: closed by NERV from its own data.`,
    '',
    ...section('Landed', [...landed, ...review]),
    ...section('Failed', failed),
    ...section('Waiting on the owner', waiting),
    'Next batch',
    '- frozen by NERV from the Workshop order once this closing is written.',
  ].join('\n');
}

/**
 * Writes the report and the sweep of a settled batch when no agent did. The sweep is recorded skipped: it names the
 * steps the proposal would close, which stay for the records-only sweep PR; nothing to close is recorded as such.
 * Idempotent: an existing report or a sweep that is no longer open is left as it is.
 */
export function autoClose(
  store: QueueStore,
  queue: number,
  evidence: ReadonlyMap<string, StepEvidence>,
  now = new Date(),
): boolean {
  const b = store.current(queue);
  if (!b || b.steps.some((s) => s.state === 'open')) return false;
  const c = store.closing(queue, b.batch);
  let wrote = false;
  if (!c || c.sweep === 'open') {
    const closable = sweepProposal(b, evidence).filter((i) => i.verdict === 'close');
    store.sweep(
      queue,
      'skipped',
      closable.length
        ? `automatic: ${closable.length} steps ready to close (${closable.map((i) => i.step).join(', ')}); the sweep PR closes them`
        : 'sweep: nothing to close',
      now,
    );
    wrote = true;
  }
  if (!c?.report) {
    store.report(queue, autoReport(b, evidence), now);
    wrote = true;
  }
  return wrote;
}
