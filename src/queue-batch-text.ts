import { prWaitText, stillText } from './job-rules.ts';
import type { PrWait } from './queues.ts';
import { queueName } from './queue-runs.ts';
import type { QueueAgent, QueueBatch, QueueClosing } from './queue-store.ts';

/** The batch as the queue file showed it: one line per step, [x] done with its PR, [skipped] with why; then its closing. */
export function queueBatchText(
  b: QueueBatch | null,
  queue: number,
  wait: PrWait | null = null,
  closing: QueueClosing | null = null,
  agent: QueueAgent | null = null,
): string {
  if (!b) return `${queueName(queue)} has no batch.`;
  const mark = { open: '[ ]', done: '[x]', skipped: '[skipped]' } as const;
  const waiting = !wait
    ? []
    : wait.passed
      ? [`Passed over: ${prWaitText(wait, 'en')}; steps of other repositories go first.`]
      : wait.open === null
        ? [
            `Waiting: the open PRs of ${wait.repo} cannot be counted (${wait.why}): the queue takes no new step until they can.`,
          ]
        : wait.draftCap !== undefined
          ? [
              `Waiting: ${wait.repo} has ${wait.drafts} draft PRs (cap ${wait.draftCap}): fix or close some; the queue takes no new step until fewer than ${wait.draftCap} are open${stillText(wait, 'en')}.`,
            ]
          : [
              `Waiting: merging catches up. ${wait.repo} has ${wait.open} ${wait.all ? 'open PRs in all' : 'ready PRs'} (limit ${wait.limit}): the queue takes no new step and resumes at ${wait.limit} or fewer${stillText(wait, 'en')}.`,
            ];
  return [
    `${queueName(queue)}, batch ${b.batch}: ${b.steps.length} steps, frozen ${b.frozen}`,
    // F-185-T07: the freeze's batch note and each step's brief.
    ...(b.note ? [`Note: ${b.note}`] : []),
    ...waiting,
    // B-368-T02: the agent outside NERV's runner on this batch.
    ...(agent
      ? [`Agent: ${agent.runner} on ${agent.step} since ${agent.since}${agent.ended ? `, ended ${agent.ended}` : ''}`]
      : []),
    // F-185-T09: the instructions step opens the batch, before its first step.
    `0. Instructions: read \`nerv queue ${queue} brief\` before step 1`,
    ...b.steps.map(
      (s, i) =>
        `${i + 1}. ${mark[s.state]} ${s.step}${s.pr ? ` · #${s.pr}` : ''}${s.note ? ` · ${s.note}` : ''}${s.brief ? ` · brief: ${s.brief}` : ''}`,
    ),
    // F-185-T05: the closing after the steps; the report's first line once written.
    ...(closing
      ? [
          `Closing sweep: ${closing.sweep}${closing.note ? ` · ${closing.note}` : ''}`,
          `Report: ${closing.report ? closing.report.trim().split('\n')[0] : 'not written'}`,
          // F-185-T14: a closed latest batch has no next one yet (the service was down, or nothing could start).
          ...(closing.sweep !== 'open' && closing.report ? [`Next batch not frozen: nerv queue ${queue} next`] : []),
        ]
      : []),
  ].join('\n');
}
