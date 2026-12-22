/**
 * F-185-T09: the instructions step that opens every batch: one brief, from this one template, that the agent reads
 * before its first step (`nerv queue N brief`). It holds what the hand-edited queue files and the coordinator's agent
 * prompts told each agent, so nothing told today is lost. The closing sweep it ends with is F-185-T05's. Plain
 * TypeScript.
 */
import { queueName } from './queue-runs.ts';
import type { QueueBatch } from './queue-store.ts';

/** The batch's brief: its steps in order, its repositories, and the rules every agent of a batch follows. */
export function batchBrief(b: Pick<QueueBatch, 'queue' | 'batch' | 'steps'>): string {
  const q = b.queue;
  const repos = [...new Set(b.steps.map((s) => s.step.slice(0, s.step.indexOf(':'))))];
  return [
    `${queueName(q)}, batch ${b.batch}: read this brief before step 1.`,
    '',
    'Steps, in this order, one after another; then the closing sweep and the report:',
    ...b.steps.map((s, i) => `${i + 1}. ${s.step}${s.brief ? ` (${s.brief})` : ''}`),
    '',
    `Repositories: ${repos.join(', ')}.`,
    `In each: git fetch, then one branch for the batch (queue/q${q}-b${b.batch}) from origin/main in your own git worktree; never edit, switch or pull the primary checkout, and never touch a live service or its install folder.`,
    '',
    'Read first, in each repository: AGENTS.md, then docs/agents/session-start.md, docs/agents/pull-requests.md and the stack rules (docs/agents/<stack>.md) of what the step touches.',
    '',
    'Each step:',
    '- Read its task file (docs/work/tasks/<ID>.json) and its record first.',
    `- Skip it with the reason (nerv queue ${q} skip STEP --note TEXT) when it asks the owner a question with no recorded answer, needs a real model run, the live service or another machine, a release publish, a scheduled job, a purchase or hardware, or a Bricks part that does not exist yet (record the Bricks need in the step's notes; never work around it locally).`,
    '- A bug fix, and any step titled "Failing test first", makes two commits in this order: first a commit holding only the failing test (run it and see it fail), then a second commit with the fix. The fix is part of the same step, never a later one; when main already has it, skip the step with that reason. Never one commit with test and source together, and never edit that test to pass; NERV sends back a "Failing test first" job whose commits do not.',
    '- UI work follows docs/STYLE-GUIDE.md, Bricks first; the PR carries a screenshot beside any approved mock.',
    `- Mark the step implemented in its record with the branch, commit and push, then write it back: nerv queue ${q} done STEP --pr N.`,
    // F-252-T01 (review of #2170): a verify step never closes or reopens on an owner check its acceptance names.
    ...(b.steps.some((s) => s.brief?.startsWith('verify and close'))
      ? [
          '- A "verify and close" step: an acceptance item that needs a look, the phone, a device or the owner leaves the step implemented; name that item in the step and the report, and never close or reopen the step for it.',
        ]
      : []),
    '',
    'Checks before a PR: the touched tests and npm run check:fast; the full suite is CI’s.',
    'Record IDs: after git fetch, take the next ID no remote branch already holds (git ls-tree -r --name-only origin/<branch> -- docs/work).',
    'PRs: one per repository for the batch, against main, marked ready, its number named in every record it touches; never merge: PRs land through the landing queue.',
    'Owner decisions: never decide for the owner; a question the records do not answer stays open: skip the step and name the question in the report. Never force-push, never print secrets, never rewrite published history.',
    'Processes: stop every process you started, by PID, never by pattern; a browser test server runs on a port of your own and stops after the run. Before you end, leave the worktree clean and delete its node_modules, dist and .angular/cache.',
    '',
    `Closing: after the steps, the closing sweep (nerv queue ${q} sweep, then nerv queue ${q} sweep done --note PRS or skip --note WHY), then the report with the headings Landed, Failed, Waiting on the owner, Next batch (nerv queue ${q} report --template, then nerv queue ${q} report --file PATH).`,
  ].join('\n');
}
