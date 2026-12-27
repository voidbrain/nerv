/**
 * F-174-T89: the line a terminal in a coding job's folder starts with: the step, whether its agent still works, the PR
 * and how to start Claude there. It is only shown: the shell never gets it (docs/decisions/web-terminals.md, section 2).
 */
import type { CodingRun } from './coding-job-history.ts';
import { flat } from './outside-text.ts';

const TITLE = 120;
const WORDS = {
  en: {
    job: 'job',
    running: 'The agent is still working.',
    finished: 'The agent has finished.',
    'no-changes': 'The agent has finished, without changes.',
    failed: 'The job failed; the agent no longer works.',
    stopped: 'The agent was stopped.',
    notStarted: 'The agent did not start.',
    goesOn: 'The agent waits for its usage limit and then goes on by itself.',
    pr: { open: '', merged: ' (merged)', closed: ' (closed)' },
    claude: 'Type claude to start Claude here.',
  },
  it: {
    job: 'lavoro',
    running: "L'agente sta ancora lavorando.",
    finished: "L'agente ha finito.",
    'no-changes': "L'agente ha finito, senza modifiche.",
    failed: "Il lavoro è fallito; l'agente non lavora più.",
    stopped: "L'agente è stato fermato.",
    notStarted: "L'agente non è partito.",
    goesOn: "L'agente aspetta il suo limite d'uso, poi continua da solo.",
    pr: { open: '', merged: ' (unita)', closed: ' (chiusa)' },
    claude: 'Scrivi claude per avviare Claude qui.',
  },
} as const;

/** The line for a folder of `terminalFolders`, or undefined when it is not that of a job NERV knows. */
export async function terminalFirstLine(
  folder: string,
  deps: {
    /** The runs that name this job, newest first (`codingRuns`). */
    runs: (jobId: string, repoId: string) => Promise<CodingRun[]>;
    language: () => 'en' | 'it';
    hasClaude: () => boolean;
  },
): Promise<string | undefined> {
  const [, repoId, jobId] = /^([^/]+)\/job-(.+)$/.exec(folder) ?? [];
  if (!repoId || !jobId) return undefined;
  const run = (await deps.runs(jobId, repoId)).find((r) => r.worktreeJob === jobId && r.repoId === repoId);
  if (!run) return undefined;
  const t = WORDS[deps.language()];
  const state = run.goesOn ? t.goesOn : run.state === 'not_started' ? t.notStarted : t[run.result];
  const step = [run.stepId ?? `${t.job} ${jobId}`, run.title && flat(run.title, TITLE)].filter(Boolean).join(', ');
  const parts = [
    `NERV: ${step}.`,
    state,
    run.pr && `PR #${run.pr}${t.pr[run.prState ?? 'open']}.`,
    deps.hasClaude() && t.claude,
  ];
  return flat(parts.filter(Boolean).join(' '), 1000);
}
