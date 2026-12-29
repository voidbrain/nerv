import { resolve } from 'node:path';

/**
 * F-258-T07: what NERV does for a running coding job in place of its agent (docs/decisions/coding-jobs.md, "What NERV
 * runs itself"): the packages are installed before it starts, and `scripts`, those of `END_SCRIPTS` that the project
 * has, run when it ends. Only what the rules and the command lines need is here; the work is in job-finish.ts.
 */
export interface JobHands {
  /** The commit the job's branch leaves the default branch at. */
  start: string;
  scripts: string[];
  /** All the project's scripts by name: no other name is taken from what a script prints. */
  names: string[];
  /** Who holds this file runs the one check of this Mac; in NERV's data folder, which no job can open. */
  lock: string;
  /** A folder of NERV's own, where the job cannot write: what was given back, and what still fails at the end. */
  notes: string;
  /** When the run's time is over (epoch ms). */
  until?: number;
  /** NERV's data home, closed to the scripts also where only the agent's environment is known. */
  nervHome?: string;
}

/** In this order: the check reads what the format wrote. */
export const END_SCRIPTS = ['format', 'check:fast'];

const running = new Map<string, JobHands>();

/** Keeps what NERV does for a starting job; the answer forgets it when the job has ended. */
export function keepHands(worktree: string, hands: JobHands): () => void {
  const key = resolve(worktree);
  running.set(key, hands);
  return () => void running.delete(key);
}

export const handsOf = (worktree: string): JobHands | undefined => running.get(resolve(worktree));

const FORMAT_FIRST = 'Run npm run format before your first npm run check:fast.';

/** The job rules' words for a job that does all this itself. */
export const BY_HAND =
  'The worktree starts without node_modules: run npm ci --offline --ignore-scripts before the first npm test or ' +
  `npm run. ${FORMAT_FIRST}`;

export const namesOf = ({ scripts }: JobHands): string => scripts.map((s) => `npm run ${s}`).join(' and ');

/** The same place in the rules when NERV does it; `atEnd` false: for an agent that NERV does not check at its end. */
export function byNerv(hands: JobHands, atEnd = true): string {
  const runs = namesOf(hands);
  const installed = 'The packages are installed: do not run npm ci.';
  if (!atEnd) return `${installed} ${FORMAT_FIRST}`;
  return (
    installed +
    (runs
      ? ` When you end, NERV itself runs ${runs}, commits the formatting and gives you back only a part that fails: ` +
        'whatever AGENTS.md or the prompt says, do not run them; run the tests you touched, commit and end.'
      : '')
  );
}
