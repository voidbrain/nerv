/**
 * F-185-T37: NERV closes a finished batch by itself. When every step is done or skipped and no agent runs it, the
 * report is written from the queue's own data (merged PRs, failed jobs, skip notes, the sweep proposal) and the sweep is
 * settled, so the freeze gate opens with no session. The supervisor reads the evidence and writes the result; only the
 * pushes that failed are read here. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { freeSkip, queueName } from './queue-runs.ts';
import type { QueueJob } from './queue-grants.ts';
import { REPORT_MAX, type QueueBatch } from './queue-store.ts';
import { openOwnerQuestions, type StepEvidence, type SweepItem } from './queue-sweep.ts';

/** A skip note that names something only the owner can do or decide. */
const OWNER_NOTE =
  /owner|question|decision|decide|approv|purchase|hardware|device|phone|release|publish|real model|live service|another machine|scheduled/i;

export interface BatchClosing {
  /** The report text, with the four headings. */
  report: string;
  /** The sweep to record: closeable steps wait for the records-only PR (F-185-T39); none: nothing to close. */
  close: SweepItem[];
  note: string;
}

const prOf = (s: { pr: number | null }) => (s.pr ? ` · #${s.pr}` : '');

/** Review of #2027: room kept for Next batch (the freeze's note and steps); each other section shares the rest. */
const NEXT_ROOM = 1000;
const LINE_MAX = 300;
/** What a push's error may take of a line, so that the branch and the way on stay in it. */
const WHY_MAX = 110;
const SECTION_MAX = Math.floor((REPORT_MAX - NEXT_ROOM - 300) / 4);

/** A section's lines, each cut to LINE_MAX, as many as fit SECTION_MAX, then how many more were left out. */
function fit(lines: readonly string[]): string {
  if (!lines.length) return '- none';
  const kept: string[] = [];
  let size = 0;
  for (const l of lines) {
    const line = l.length > LINE_MAX ? `${l.slice(0, LINE_MAX - 1)}…` : l;
    if (size + line.length + 1 > SECTION_MAX - 80) break;
    kept.push(line);
    size += line.length + 1;
  }
  const more = lines.length - kept.length;
  if (more) kept.push(`- … ${more} more not shown (the report keeps under ${REPORT_MAX} characters)`);
  return kept.join('\n');
}

/** The first line of a report NERV wrote itself; an agent's report never carries it. */
const BY_NERV = "closed by NERV from the queue's own data.";
const NEXT_HEADING = '## Next batch';

/** Whether NERV wrote this report (its Next batch then takes the freeze's outcome). */
export const reportByNerv = (report: string): boolean => report.includes(BY_NERV);

/** F-185-T40: Next batch names this many steps, then "+N more". */
export const NEXT_STEPS_MAX = 5;

/** The freeze's note and its steps (capped to NEXT_STEPS_MAX, then "+N more"), the note cut to LINE_MAX. */
export function nextBatchText(note: string, steps: readonly string[]): string {
  const cut = note.length > LINE_MAX ? `${note.slice(0, LINE_MAX - 1)}…` : note;
  if (!steps.length) return cut;
  const more = steps.length - NEXT_STEPS_MAX;
  return `${cut} Steps: ${steps.slice(0, NEXT_STEPS_MAX).join(', ')}${more > 0 ? ` +${more} more` : ''}.`;
}

/** NERV's report with its Next batch section set to what the freeze did. */
export const withNextBatch = (report: string, next: string): string =>
  `${report.slice(0, report.lastIndexOf(NEXT_HEADING))}${NEXT_HEADING}\n${next}`;

/** B-516-T13: why the job's PR did not open, by the first line of its last push's error; null when that opened, or none ran. */
function notOpened(db: DatabaseSync, jobId: string): string | null {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'actions'").get()) return null;
  const last = db
    .prepare(
      `SELECT e.kind, json_extract(e.payload, '$.error') AS error FROM actions x JOIN events e
       ON e.sortie_id = x.sortie_id AND e.action_id = x.id AND e.kind IN ('action.done', 'action.failed')
       WHERE x.tool = 'coding.push_pr' AND json_extract(x.args, '$.branch') = ? ORDER BY e.sequence DESC LIMIT 1`,
    )
    .get(`coding/${jobId}`) as { kind: string; error: string | null } | undefined;
  if (last?.kind !== 'action.failed') return null;
  const why = (last.error ?? '').split('\n')[0]!.trim() || 'the push failed.';
  return why.length > WHY_MAX ? `${why.slice(0, WHY_MAX - 1)}…` : why;
}

/**
 * The batch's closing from its own data. Landed: done steps whose PR merged; a done step whose PR is open is "in review".
 * B-516-T13: a done step without a PR never reads as landed: it waits on the owner when its PR did not open, and is
 * listed by itself when nothing says that one was tried.
 * Failed: a step whose last job failed, with the cause, and a done step whose PR closed without merging. Waiting on the
 * owner: skips whose note names an owner action, open owner questions on the batch's steps, and the steps the sweep
 * keeps implemented for a check a merge cannot prove. Next batch: filled with the freeze's outcome once it ran. Each
 * section is capped so the report, Next batch included, stays under the store's limit (review of #2027).
 */
export function closeBatch(
  b: QueueBatch,
  items: readonly SweepItem[],
  evidence: ReadonlyMap<string, StepEvidence>,
  jobs: readonly QueueJob[],
  db?: DatabaseSync,
): BatchClosing {
  const landed: string[] = [];
  const failed: string[] = [];
  const waiting: string[] = [];
  const noPr: string[] = [];
  const prState = (step: string) => {
    const pr = evidence.get(step)?.pr;
    return pr !== null && pr !== undefined && typeof pr !== 'string' ? pr.state : null;
  };
  for (const s of b.steps) {
    const task = evidence.get(s.step)?.task;
    if (task && typeof task !== 'string')
      for (const question of openOwnerQuestions(task)) waiting.push(`- ${s.step}${prOf(s)} · ${question}`);
    if (s.state === 'done' && s.pr !== null && prState(s.step) === 'CLOSED')
      failed.push(`- ${s.step}${prOf(s)} · closed without merging`);
    else if (s.state === 'done' && s.pr !== null)
      landed.push(`- ${s.step}${prOf(s)} · ${prState(s.step) === 'MERGED' ? 'merged' : 'in review'}`);
    else if (s.state === 'done') {
      const job = jobs.filter((j) => j.step === s.step).at(-1)?.jobId;
      const why = db && job ? notOpened(db, job) : null;
      if (why)
        waiting.push(
          `- ${s.step} · done, but its PR did not open: ${why} Its work is on coding/${job}: Open PR on its job (Coding page) tries again.`,
        );
      else noPr.push(`- ${s.step}`);
    }
    if (s.state === 'skipped' && !freeSkip(s, false)) {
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
  const back = b.steps.filter((s) => freeSkip(s, false)).length;
  const given = back ? ` ${back} ${back === 1 ? 'step' : 'steps'} given back by a Stop.` : '';
  const report = [
    `${queueName(b.queue)}, batch ${b.batch}: ${BY_NERV}${given}`,
    '',
    '## Landed',
    fit(landed),
    '',
    ...(noPr.length ? ['## Done, no PR named', fit(noPr), ''] : []),
    '## Failed',
    fit(failed),
    '',
    '## Waiting on the owner',
    fit(waiting),
    '',
    NEXT_HEADING,
    'Not frozen yet: NERV freezes it next (a step needing judgement is listed above and does not hold it).',
  ].join('\n');
  const note = close.length
    ? `sweep proposal: close ${close.map((i) => i.step).join(', ')}; NERV opens one records-only PR for those whose PR merged`
    : 'sweep: nothing to close';
  return { report, close, note };
}
