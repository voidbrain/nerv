/**
 * F-185-T37: NERV closes a finished batch by itself. The report is written from queue state and the sweep evidence
 * (Landed: merged PRs, an open one as in review; Failed: failed jobs with their cause; Waiting on the owner: skip notes
 * that name an owner action; Next batch: the freeze plan), and the sweep is decided from `sweepProposal`. Pure; the
 * supervisor reads the evidence and stores the result. Plain TypeScript.
 */
import type { QueueJob } from './queue-grants.ts';
import type { QueueBatch } from './queue-store.ts';
import type { StepEvidence, SweepItem } from './queue-sweep.ts';

/** A skip note that names something only the owner (or a device, a purchase, a release) can do. */
const OWNER_NOTE = /owner|question|decide|decision|approv|hardware|device|purchase|release|live service|model run/i;

export interface BatchClosing {
  report: string;
  /** The sweep's end state: done names the PRs; skipped says why (nothing to close, or what waits for judgement). */
  sweep: { state: 'done' | 'skipped'; note: string };
}

const list = (lines: string[]) => (lines.length ? lines.map((l) => `- ${l}`).join('\n') : '- none');

/** The report and the sweep of a batch whose every step is done or skipped. */
export function closeBatch(
  batch: QueueBatch,
  jobs: readonly QueueJob[],
  evidence: ReadonlyMap<string, StepEvidence>,
  items: readonly SweepItem[],
  sweepPrs?: string,
): BatchClosing {
  const landed: string[] = [];
  const failed: string[] = [];
  const waiting: string[] = [];
  for (const s of batch.steps) {
    const pr = s.pr !== null ? ` · #${s.pr}` : '';
    if (s.state === 'done') {
      const ev = evidence.get(s.step)?.pr;
      const state = ev && typeof ev !== 'string' ? ev.state : null;
      landed.push(
        state === 'MERGED'
          ? `${s.step}${pr} merged`
          : `${s.step}${pr} ${s.pr === null ? 'done, no PR named' : 'in review'}`,
      );
    } else if (s.state === 'skipped') {
      const note = s.note?.trim() || 'no reason given';
      (OWNER_NOTE.test(note) ? waiting : failed).push(`${s.step} skipped: ${note}`);
    }
  }
  for (const j of jobs)
    if (j.state === 'failed')
      failed.push(`${j.step} job ${j.jobId} failed (${j.cause ?? j.reason ?? 'unknown cause'})`);
  for (const i of items)
    if (i.verdict === 'keep' && !/not merged/.test(i.reason)) waiting.push(`${i.step} stays implemented: ${i.reason}`);
  const report = [
    `Closed by NERV from its own data (batch ${batch.batch}).`,
    `Landed\n${list(landed)}`,
    `Failed\n${list(failed)}`,
    `Waiting on the owner\n${list(waiting)}`,
    'Next batch\nThe next batch freezes by itself from the Workshop order (nerv queue ' + `${batch.queue} next).`,
  ].join('\n\n');
  const closing = items.filter((i) => i.verdict === 'close');
  const sweep: BatchClosing['sweep'] =
    closing.length === 0
      ? { state: 'skipped', note: 'sweep: nothing to close' }
      : sweepPrs
        ? { state: 'done', note: sweepPrs }
        : {
            state: 'skipped',
            note: `closing left to the records PR path: ${closing.map((i) => i.step).join(', ')}`.slice(0, 480),
          };
  return { report, sweep };
}
