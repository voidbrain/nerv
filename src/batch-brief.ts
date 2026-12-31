/**
 * F-185-T09: the instructions step that opens every batch: one brief, from this one template, that the agent reads
 * before its first step (`nerv queue N brief`). It holds what the hand-edited queue files and the coordinator's agent
 * prompts told each agent, so nothing told today is lost. The closing sweep it ends with is F-185-T05's. Plain
 * TypeScript.
 */
import { queueName } from './queue-runs.ts';
import type { QueueBatch } from './queue-store.ts';

type Batch = Pick<QueueBatch, 'queue' | 'batch' | 'steps'>;

/**
 * B-467-T06: the brief of the jobs NERV starts for a batch, one job a step. A job is on a branch NERV made, never
 * pushes and closes no batch, so it is not told to: the other rules are the batch brief's own.
 */
export const jobBrief = (b: Batch): string => brief(b, true);

/** The batch's brief for an agent outside NERV's jobs (`nerv queue N brief`, MCP): it makes the branch and the PR. */
export const batchBrief = (b: Batch): string => brief(b, false);

/** The batch's brief: its steps in order, its repositories, and the rules every agent of a batch follows. */
function brief(b: Batch, job: boolean): string {
  const q = b.queue;
  const repos = [...new Set(b.steps.map((s) => s.step.slice(0, s.step.indexOf(':'))))];
  return [
    `${queueName(q)}, batch ${b.batch}: read this brief before step 1.`,
    '',
    job
      ? "The batch's steps; your job is only the step it was started for, each other one is a job of its own:"
      : 'Steps, in this order, one after another; then the closing sweep and the report:',
    ...b.steps.map((s, i) => `${i + 1}. ${s.step}${s.brief ? ` (${s.brief})` : ''}`),
    '',
    `Repositories: ${repos.join(', ')}.`,
    job
      ? 'NERV made your worktree and your branch, coding/<job>: <job> is the name of your worktree folder after "job-". HEAD is detached there; commit, and NERV moves the branch to your last commit. Make no other branch or worktree, and name this branch in the record; never edit, switch or pull the primary checkout, and never touch a live service or its install folder.'
      : `In each: git fetch, then one branch for the batch (queue/q${q}-b${b.batch}) from origin/main in your own git worktree; never edit, switch or pull the primary checkout, and never touch a live service or its install folder.`,
    '',
    'Read first, in each repository: AGENTS.md, then docs/agents/session-start.md, docs/agents/pull-requests.md and the stack rules (docs/agents/<stack>.md) of what the step touches.',
    '',
    'Each step:',
    '- Read its task file (docs/work/tasks/<ID>.json) and its record first.',
    `- Skip it with the reason (${job ? 'queue_progress: skipped, with the note' : `nerv queue ${q} skip STEP --note TEXT`}) when it asks the owner a question with no recorded answer, needs a real model run, the live service or another machine, a release publish, a scheduled job, a purchase or hardware, or a Bricks part that does not exist yet (record the Bricks need in the step's notes; never work around it locally).`,
    '- A bug fix, and any step titled "Failing test first", makes two commits in this order: first a commit holding only the failing test (run it and see it fail), then a second commit with the fix. The fix is part of the same step, never a later one; when main already has it, skip the step with that reason. Never one commit with test and source together, and never edit that test to pass; NERV sends back a "Failing test first" job whose commits do not.',
    '- UI work follows docs/STYLE-GUIDE.md, Bricks first; the PR carries a screenshot beside any approved mock.',
    job
      ? '- When its acceptance is met: status "implemented", 0 agent hours, a note under its record, not the step (npm run new -- note <RECORD> --text "…"; without that command, a dated line in the record), and commit. A part lands with its first use, else check:conventions refuses it. Unfinished: it stays "planned" with its remaining hours. Do not push: NERV pushes, opens the PR and adds its number. Then report the step with queue_progress: done, with no PR; without queue_progress, say done or skipped, with the reason, in your last message.'
      : `- Mark the step implemented in its record with the branch, commit and push, then write it back: nerv queue ${q} done STEP --pr N.`,
    // F-185-T39: the one sentence that lets NERV close the step by itself (src/sweep-pr.ts).
    '- End the step\'s last dated line with "Nothing is left to check." only when that is true: no look, device, owner, live service, unfinished part or later step it waits for. NERV closes such a step by itself once its PR merged on green CI; any other step waits for a person.',
    // F-185-T53: the exact mark `looksIn` reads (src/queue-sweep.ts).
    '- When all that is left is to see that a role or a duty of NERV runs on the installed NERV, end that line with [look: role <id>] or [look: duty <id>], the ids of src/keeper-roles.ts and src/keeper-duties.ts: NERV makes that look itself after the update and marks the step with what it saw. Any other look is named with what to look at.',
    // F-252-T01 (review of #2170): a verify step never closes or reopens on an owner check its acceptance names.
    ...(b.steps.some((s) => s.brief?.startsWith('verify and close'))
      ? [
          `- A "verify and close" step: an acceptance item that needs a look, the phone, a device or the owner leaves the step implemented; name that item in the step and ${job ? 'in your note' : 'the report'}, and never close or reopen the step for it.`,
          // F-256-T57: another job built it, so this one may close it; check:rules refuses "done" on an implemented step.
          ...(job
            ? [
                '- When every item is met on main, close the step: status "closed", 0 hours left, and in its effort\'s basis "Closed <day>" and, without a measured time, "No actual: <reason>". Was it the last open step of its record: npm run work:close -- <record> --evidence="…". Otherwise it stays implemented, and its last line says what is left and who does it.',
              ]
            : []),
        ]
      : []),
    '',
    'Checks before a PR: the touched tests and npm run check:fast; the full suite is CI’s.',
    'Record IDs: after git fetch, take the next ID no remote branch already holds (git ls-tree -r --name-only origin/<branch> -- docs/work).',
    job
      ? 'PR: NERV opens one for your step. Never push, open, merge or land one.'
      : 'PRs: one per repository for the batch, against main, marked ready, its number named in every record it touches; never merge: PRs land through the landing queue.',
    `Owner decisions: never decide for the owner; a question the records do not answer stays open: skip the step and name the question in the ${job ? 'skip note' : 'report'}. Never force-push, never print secrets, never rewrite published history.`,
    'Processes: stop every process you started, by PID, never by pattern; a browser test server runs on a port of your own and stops after the run. Before you end, leave the worktree clean and delete its node_modules, dist and .angular/cache.',
    '',
    job
      ? 'Closing: NERV closes the batch itself; a job makes no closing sweep and no batch report.'
      : `Closing: after the steps, the closing sweep (nerv queue ${q} sweep, then nerv queue ${q} sweep done --note PRS or skip --note WHY), then the report with the headings Landed, Failed, Waiting on the owner, Next batch (nerv queue ${q} report --template, then nerv queue ${q} report --file PATH).`,
  ].join('\n');
}
