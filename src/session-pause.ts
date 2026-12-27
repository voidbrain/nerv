import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { redactValue } from './chat-secrets.ts';
import { checkSession, inJobWorktree, JOB_WORKTREE_REFUSED } from './headless-resume.ts';
import type { SessionPause, SessionPauses } from './session-pauses.ts';
import type { SessionLimit } from './window-hold.ts';

/** F-272-T03: the wake-up comes this long after the reset, so the window has surely renewed. */
export const WAKE_AFTER_RESET_MS = 3 * 60_000;

/** One worktree of the coordinator's work: its branch, head and the agent that worked in it. */
export interface HandoffWorktree {
  path: string;
  branch: string;
  head: string;
  agent: string;
  /** True once the agent has ended; a pause waits for it. */
  stopped: boolean;
  /** True when the folder holds changes not committed: the work is saved first. */
  uncommitted: boolean;
}

/**
 * The one handoff note of a coordinator session (docs/agents/task-context.md). Another AI goes on from it without the
 * first session's transcript, so each list says "none" when empty rather than being left out.
 */
export interface HandoffNote {
  repo: string;
  tasks: string[];
  /** The coordinator's own folder. */
  coordinatorFolder: string;
  worktrees: HandoffWorktree[];
  prs: string[];
  running: string[];
  checksRun: string[];
  checksLeft: string[];
  claims: string[];
  limits: string[];
  /** The owner's open questions. */
  questions: string[];
  next: string;
}

const LISTS = [
  'tasks',
  'worktrees',
  'prs',
  'running',
  'checksRun',
  'checksLeft',
  'claims',
  'limits',
  'questions',
] as const;
const TEXTS = ['repo', 'coordinatorFolder', 'next'] as const;

/** Names every refusal of a note; empty when the note may be kept. */
export function noteProblems(note: HandoffNote): string[] {
  const out: string[] = [];
  for (const k of TEXTS) if (typeof note[k] !== 'string' || !note[k].trim()) out.push(`The note lacks its ${k}.`);
  for (const k of LISTS)
    if (!Array.isArray(note[k]) || note[k].length === 0)
      out.push(`The note lacks its ${k} (write "none" when there is none).`);
  for (const w of Array.isArray(note.worktrees) ? note.worktrees : []) {
    for (const k of ['path', 'branch', 'head', 'agent'] as const)
      if (typeof w[k] !== 'string' || !w[k].trim()) out.push(`A worktree of the note lacks its ${k}.`);
    if (w.uncommitted) out.push(`The note names uncommitted work in ${w.path}: commit it first.`);
    if (!w.stopped) out.push(`Agent ${w.agent} in ${w.path} has not stopped.`);
  }
  if (JSON.stringify(redactValue(note)) !== JSON.stringify(note))
    out.push('The note holds what looks like a secret: take it out.');
  return out;
}

export interface PauseInput {
  home: string;
  sessionPauses: SessionPauses;
  /** The reading (`sessionLimits` of window-hold): the reset comes from it, never from the caller. */
  limits: readonly SessionLimit[];
  note: HandoffNote;
  sessionId: string;
  repoPath: string;
  branch: string;
  now?: number;
}

export interface PauseResult {
  pause: SessionPause;
  /** True when the same pause was recorded before. */
  existing?: true;
  /** Epoch milliseconds to wake the session: three minutes after the reset; null for a pause that waits for the owner. */
  wakeAt: number | null;
  /** The note, in NERV's own data on this machine, never in Git. */
  notePath: string;
}

/** What `nerv session-limit pause` prints. */
export const pauseText = (paused: PauseResult): string =>
  JSON.stringify(
    {
      wakeAt: paused.wakeAt === null ? null : new Date(paused.wakeAt).toISOString(),
      note: paused.notePath,
      existing: paused.existing === true,
    },
    null,
    2,
  );

/** Records the pause once and keeps its note; refuses before anything is written when the session, the note or the reading is not fit. */
export function pauseSession(input: PauseInput): PauseResult {
  checkSession(input);
  if (inJobWorktree(input.repoPath)) throw new Error(`Not paused: ${JOB_WORKTREE_REFUSED}.`);
  const problems = noteProblems(input.note);
  if (problems.length) throw new Error(`Not paused: ${problems.join(' ')}`);
  const reading = input.limits.find((l) => l.provider === 'claude' && l.window === 'five-hour');
  const resetAt = reading?.resetsAt ? Date.parse(reading.resetsAt) : NaN;
  if (!Number.isFinite(resetAt))
    throw new Error('Not paused: there is no reading of the five-hour window to take the reset from.');
  const dir = join(input.home, 'handoffs');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const notePath = join(dir, `${input.sessionId}.json`);
  writeFileSync(notePath, `${JSON.stringify(input.note, null, 2)}\n`, { mode: 0o600 });
  // The mode above holds only for a new file.
  chmodSync(notePath, 0o600);
  // F-272-T04: the pause waits for its own window to take it; NERV resumes nothing.
  const { pause, existing } = input.sessionPauses.pause(
    { sessionId: input.sessionId, repoPath: input.repoPath, branch: input.branch.trim(), resetAt, notePath },
    input.now,
  );
  return { pause, ...(existing ? { existing } : {}), wakeAt: pause.wakeAt, notePath };
}
