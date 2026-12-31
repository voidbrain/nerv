/**
 * F-256-T58: what goes wrong, as data beside the roles (src/keeper-roles.ts): each kind of trouble names its role, what
 * sees it and what ends it. One without all three is a hole and needs the open step that will fill it. The two lists are
 * those of docs/design/F-256-who-does-what.md. Plain TypeScript.
 */
import type { ProjectRole } from './duty-types.ts';

/** A step in one of these leaves nothing for a builder. */
export const FINISHED: readonly string[] = ['implemented', 'verified', 'closed'];

export interface Trouble {
  id: string;
  what: string;
  /** The id of the role that should catch it; none is a hole. */
  role?: string;
  /** What sees it; none is a hole. */
  seenBy?: string;
  /** What ends it; none is a hole. */
  endedBy?: string;
  /** The steps that will fill the hole; one of them is open. */
  steps?: readonly string[];
}

/** The faults and hand-made work of 29 and 30 December 2026, by role. */
export const TROUBLES: readonly Trouble[] = [
  {
    id: 'queue-stands',
    what: 'A queue stands, or stops whole for one step',
    role: 'dispatcher',
    seenBy: 'The look of the project keeper at the queues that start nothing',
    endedBy: 'The step that waits is put aside with its reason, and the queue goes on',
  },
  { id: 'queue-wrong-cause', what: 'A queue names a wrong cause', role: 'dispatcher', steps: ['F-185-T52'] },
  {
    id: 'built-waits-confirm',
    what: 'Built steps wait for days to be confirmed and hold others',
    role: 'reviewer',
    steps: ['F-240-T05', 'F-240-T06', 'F-185-T55'],
  },
  {
    id: 'many-small-prs',
    what: 'Many small pull requests, each with its own round of checks; four notes fill the limit of drafts',
    role: 'lander',
    steps: ['project-harness:F-173-T45', 'F-185-T54'],
  },
  {
    id: 'document-outside-nerv',
    what: 'An agent shows or saves a document outside NERV',
    role: 'harness',
    steps: ['project-harness:F-173-T44'],
  },
  {
    id: 'plan-outside-index',
    what: 'A plan changes outside the live index',
    role: 'planner',
    steps: ['F-256-T46', 'F-256-T83', 'F-256-T84', 'F-256-T85', 'F-256-T47'],
  },
  {
    id: 'step-overtaken',
    what: 'A step was overtaken by a newer one',
    role: 'planner',
    steps: ['F-256-T45', 'F-256-T94'],
  },
  {
    id: 'builder-title-on-owner-list',
    what: "A builder's title lands on the owner's list",
    role: 'planner',
    steps: ['F-256-T48'],
  },
  {
    id: 'finished-on-side-branch',
    what: 'Finished work stays on a side branch',
    role: 'project-keeper',
    seenBy: 'src/side-branches.ts, after seven days',
    steps: ['F-256-T50'],
  },
  {
    id: 'long-conversation',
    what: 'A long conversation runs on lost details',
    role: 'dispatcher',
    steps: ['F-256-T49', 'F-256-T80', 'F-256-T81'],
  },
  {
    id: 'risky-change-unread',
    what: 'A risky or a visible change is read by somebody who knows what to look for',
    role: 'security-reviewer',
    steps: ['F-256-T20', 'F-256-T90', 'F-256-T91'],
  },
  { id: 'nerv-down', what: 'NERV itself is down', role: 'machine-keeper', steps: ['F-256-T30'] },
  {
    id: 'harness-update-not-carried',
    what: 'A new version of the harness reaches the projects',
    role: 'updater',
    seenBy: 'The project keeper',
    steps: ['F-256-T61'],
  },
  {
    id: 'after-update-look',
    what: 'After an update, somebody looks whether everything works',
    role: 'updater',
    seenBy: 'Its own look, not what a finished step promised to show',
    endedBy: 'NERV marks the step with what it saw; after three days without it the owner gets the look',
  },
  {
    id: 'work-beside-the-queues',
    what: 'Work that is no step of a backlog runs beside the queues, seen and counted by nobody',
    role: 'dispatcher',
    steps: ['F-256-T52', 'F-256-T64', 'F-256-T65', 'F-256-T63'],
  },
  {
    id: 'done-purpose-not-reached',
    what: 'A role says "done" and its purpose is not reached',
    role: 'reviewer',
    steps: ['F-256-T51', 'F-185-T59'],
  },
];

/** The whole history, sorted by cause: 836 faults of NERV, the harness and the Coordinator, 389 of ten other projects. */
export const HISTORY: readonly Trouble[] = [
  {
    id: 'repair-covers-own-place',
    what: 'A repair covers only its own place: nearly all kinds',
    role: 'harness',
    steps: ['project-harness:F-173-T46'],
  },
  {
    id: 'test-fails-on-speed-or-machine',
    what: 'A test fails on speed, date, machine or leftovers: 156',
    role: 'harness',
    steps: ['project-harness:F-173-T47'],
  },
  {
    id: 'right-in-check-wrong-to-eye',
    what: 'Right in the check, wrong to the eye; cut, covered, colours, keyboard, names of the code: 163',
    role: 'interface-reviewer',
    steps: ['project-harness:F-173-T48', 'F-256-T90', 'F-256-T91'],
  },
  {
    id: 'number-or-state-not-true',
    what: 'A number or a state that is not true: 95',
    role: 'project-keeper',
    steps: ['F-256-T53', 'F-256-T67', 'F-256-T68', 'F-256-T69', 'F-256-T70'],
  },
  {
    id: 'check-proves-less-than-it-says',
    what: 'A check that proves less than it says, or refuses right work; a shared script that stops: 108',
    role: 'harness',
    steps: ['project-harness:F-173-T50'],
  },
  {
    id: 'lost-error-done-and-not',
    what: 'A lost error, wrong input, a part shown as the whole, "done" and it is not, built and not reached: 124',
    role: 'reviewer',
    steps: ['project-harness:F-173-T51'],
  },
  {
    id: 'page-tells-older-state',
    what: 'A page or README tells an older state: 50',
    role: 'harness',
    steps: ['project-harness:F-173-T49'],
  },
  {
    id: 'one-bad-item-stops-all',
    what: 'One bad item stops all; a fixed limit; lost in a restart; works only in a terminal: 52',
    role: 'dispatcher',
    steps: ['F-256-T55', 'F-256-T71', 'F-256-T72', 'F-256-T73'],
  },
  {
    id: 'queue-stands-reason-lost',
    what: 'A queue stands, and its reason is lost',
    role: 'dispatcher',
    steps: ['F-185-T50', 'F-185-T51', 'F-185-T52', 'F-185-T57', 'F-185-T58', 'F-185-T59'],
  },
  {
    id: 'finished-nobody-confirmed',
    what: 'Finished, and nobody confirmed it',
    role: 'reviewer',
    steps: ['F-240-T05', 'F-240-T06', 'F-256-T56', 'F-256-T78', 'F-256-T79'],
  },
  {
    id: 'owner-words-lost',
    what: 'What the owner asks, says and expects is lost',
    role: 'misato',
    steps: ['F-256-T54', 'F-256-T74', 'F-256-T75', 'F-256-T76', 'F-256-T25', 'F-256-T77', 'F-256-T27', 'F-256-T47'],
  },
  {
    id: 'risky-file-device-service',
    what: 'A risky file, a real device, an outside service',
    role: 'security-reviewer',
    steps: ['project-harness:F-173-T52', 'F-256-T20'],
  },
  {
    id: 'same-thing-in-several-projects',
    what: 'The same thing built in several projects',
    role: 'harness',
    steps: ['project-harness:F-173-T53', 'project-harness:F-173-T20'],
  },
];

/** A step of another project (`repo:ID`) is not read here, so it is never called finished. */
const isOpen = (step: string, statuses: ReadonlyMap<string, string>): boolean =>
  step.includes(':') || !FINISHED.includes(statuses.get(step) ?? 'closed');

/** What is wrong with a list of troubles held against the roles; empty when it holds. */
export function troubleProblems(
  troubles: readonly Trouble[],
  roles: readonly ProjectRole[],
  statuses?: ReadonlyMap<string, string>,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of troubles) {
    const say = (what: string) => out.push(`${t.id}: ${what}`);
    if (seen.has(t.id)) say('named twice');
    seen.add(t.id);
    if (!t.role) say('no role should catch it');
    else if (!roles.some((r) => r.id === t.role)) say(`no role has it: ${t.role}`);
    // A hole is allowed only with the open step that will fill it.
    const hole = !t.role || !t.seenBy || !t.endedBy;
    if (hole && !t.steps?.some((s) => !statuses || isOpen(s, statuses)))
      say('a hole (it lacks a role, what sees it or what ends it) and no step will fill it, none is open');
  }
  return out;
}
