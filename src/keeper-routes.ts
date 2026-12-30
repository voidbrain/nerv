/**
 * F-256-T13: who takes each kind of finding, as data, the cheapest thing that does it first
 * (docs/design/F-256-who-does-what.md, "The ladder"): what plain code already clears by itself gets its time, the rest
 * is a job of the coding queues. The order of the table is the order of the repairs. A kind without a line does not
 * compile. Plain TypeScript.
 */
import type { FindingKind } from './keeper-duties.ts';

/** The project whose files the others copy: one cause in two projects or more is repaired there, once. */
export const HARNESS = 'project-harness';

export interface Route {
  /** Something in NERV or Coordinator clears it by itself; a job starts only when it still stands after these hours. */
  byItself?: number;
  /** Its cause may be the harness: the same finding in two projects is one repair there. */
  shared?: true;
  /** The project whose code is repaired, when it is not the one with the finding. */
  repo?: string;
  /** Each finding is a job of its own; otherwise those of one kind in one project are one job. */
  each?: true;
  /** What stands in its place still has to be closed by a person: the repair ends in that question. */
  replaces?: true;
  /** What the job is told beside the finding. */
  brief: string;
}

export const ROUTES: Record<FindingKind, Route> = {
  'main-ci': { brief: 'Find why the last run on main is red and repair the cause. Never skip or loosen a check.' },
  'service-behind': {
    byItself: 24,
    brief:
      'The service was not updated for a day. Find what in the code keeps its update from starting and repair that. Never touch the running service or its folder.',
  },
  'security-alerts': {
    brief:
      'Repair what the open alerts name, first the most severe: a newer version of the package, or the code itself. Never dismiss an alert.',
  },
  'copied-files': {
    shared: true,
    brief: "Make each named file the harness's again. A difference that is needed becomes a fork with its reason.",
  },
  'checks-off': {
    shared: true,
    brief: 'Switch the check on and repair what it then finds. Never lower a limit to make it pass.',
  },
  'rules-open': {
    shared: true,
    brief:
      'Give each open rule or instruction its answer: a check, a person who judges, or remove it when it is out of date. One job takes a part it can finish; then record what is left as a step.',
  },
  'harness-version': { shared: true, brief: 'Bring the project to the newest harness, as its maintenance page says.' },
  'finding-outcomes': {
    brief:
      'Give each unanswered review finding its outcome with a date where the project keeps them: repaired, a step, declined or nothing. Repair the small ones here.',
  },
  'waits-on-done': { brief: 'Record that the wait is over in the steps named, and nothing else.' },
  'idle-prs': {
    each: true,
    replaces: true,
    brief:
      'Read the pull request with its comments and checks, and what main has since. When its work is still wanted, bring it onto your own branch, repaired. When main has it or something took its place, it is declined or nothing, and the proof is the commit or file of main that shows it. Never push to it or close it.',
  },
  landing: {
    byItself: 6,
    repo: 'nerv',
    brief:
      "The lander of NERV does not go on in this project. Find why in NERV's code and repair that. Never merge, close or push to the pull request.",
  },
  'approvals-open': {
    each: true,
    brief: 'Record the step that carries out what the owner agreed to, and name it beside his yes. Build nothing here.',
  },
  'late-reviews': { brief: 'Do the review that is late, as its page says, and commit its dated result.' },
  coverage: { brief: 'Measure the coverage as the coverage guide says and commit the new table.' },
  'job-friction': { brief: 'Remove the cause named, in the script or brief that makes jobs repeat it.' },
  'real-hours': {
    brief:
      'Write the real hours of the named closed steps, as their jobs recorded them, or why nobody knows them. Never guess one.',
  },
  'steps-not-closed': {
    byItself: 72,
    brief:
      'The daily closing left these finished steps. Close those whose proof is complete, and write in each other one what is missing.',
  },
  'folders-left': {
    byItself: 48,
    repo: 'nerv',
    brief: 'The nightly sweep left these folders for two days. Find why it does not take them and repair the sweep.',
  },
};
