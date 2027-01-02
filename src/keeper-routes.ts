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
  /** Something in NERV or Coordinator clears it by itself; a job starts only when it still stands after these hours (Infinity: never). */
  byItself?: number;
  /** Its cause may be the harness: the same finding in two projects is one repair there. */
  shared?: true;
  /** The project whose code is repaired, when it is not the one with the finding. */
  repo?: string;
  /** Each finding is a job of its own; otherwise those of one kind in one project are one job. */
  each?: true;
  /** Many can wait at once and none is urgent: a limit of its own a day, and only where few drafts stand (src/repair-day.ts). */
  spare?: true;
  /** What stands in its place still has to be closed by a person: the repair ends in that question. */
  replaces?: true;
  /** NERV reads what is to be repaired and hands it over (src/keeper-evidence.ts); without it no job starts. */
  evidence?: true;
  /** B-651-T03: Dependabot may open the pull request for it: it is looked at again until its job ends. */
  bot?: true;
  /** It can touch a weakness: what others would read of it is looked at before the push (src/repair-push.ts). */
  delicate?: true;
  /** What others may read of it, when the finding itself is not for them. */
  title?: string;
  /** What the job is told beside the finding. */
  brief: string;
}

export const ROUTES: Record<FindingKind, Route> = {
  'main-ci': {
    evidence: true,
    delicate: true,
    brief: 'Find why the last run on main is red and repair the cause. Never skip or loosen a check.',
  },
  'service-behind': {
    byItself: 24,
    brief:
      'The service was not updated for a day. Find what in the code keeps its update from starting and repair that. Never touch the running service or its folder.',
  },
  'security-alerts': {
    evidence: true,
    bot: true,
    delicate: true,
    title: 'Packages have a newer version that is needed.',
    brief:
      'Bring each package named to at least its version, repair what that breaks and run the checks. Branch, commit, pull request and record say only the packages and their versions, never why.',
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
    evidence: true,
    each: true,
    replaces: true,
    brief:
      'Read what is wrong with the pull request below, its branch, and what main has since. When its work is still wanted, bring it onto your own branch, repaired. When main has it or something took its place, it is declined or nothing, and the proof is the commit or file of main that shows it. Never push to it or close it.',
  },
  'branches-left': {
    each: true,
    brief:
      "Compare the branch with main and with its open step. When its work is still wanted, bring it onto your own branch with its tests, naming its author. When main has it in another form or nobody wants it any more, write that in the step with the branch's name and the commit or file of main that shows it. Never push to the branch or delete it.",
  },
  landing: {
    byItself: 6,
    repo: 'nerv',
    brief:
      "The lander of NERV does not go on in this project. Find why in NERV's code and repair that. Never merge, close or push to the pull request.",
  },
  'queues-stopped': {
    repo: 'nerv',
    brief:
      "A coding queue has work and starts none of it. Find why in NERV's code and repair that, so that the queue goes on by itself. Never touch the running service, its database or the queue.",
  },
  // F-256-T73: a word before, not a fault: no job is ever started for it, and landing or closing pull requests ends it.
  'limits-near': { byItself: Infinity, brief: 'Nothing is repaired here.' },
  'approvals-open': {
    each: true,
    brief: 'Record the step that carries out what the owner agreed to, and name it beside his yes. Build nothing here.',
  },
  'too-big': {
    each: true,
    brief:
      'Split the step named, in the backlog only: build none of it. Read its task file and the code it touches. Each part is a step of the same record (of a new one when that has no number left) with at most 3 agent hours, the failing test it starts with in its acceptance, and the files it changes in its resources. The old step stays as the last part, with the hours it still has, fewer than before, and depends on the other parts: so they take its place in the order, and what waits for it still waits for all of it. Every line of its acceptance goes to one part; none is dropped. When only a line needs another reader, a real model, another machine or the owner, that line becomes a step of its own that depends on the old one, and the rest stays ready with the hours it needs. A stronger model is no answer to size. Ask the owner only when the split changes what is built.',
  },
  // Its evidence is always the owner's question: no job reaches the folders of the Mac.
  'stray-documents': { evidence: true, brief: 'The owner says where each document goes. Move nothing.' },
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
  'late-looks': {
    each: true,
    spare: true,
    brief:
      'Look at the step as its acceptance says, with the evidence in its record: close it, or open it again with what is missing. When only the owner can look, give that look a step of his and let this one depend on it.',
  },
};
