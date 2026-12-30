/**
 * F-256-T19: a keeper's look as a page shows it. Its own file, free of Node imports, so the web app can share the shape
 * (src/keeper-proofs.ts builds it).
 */
export type LookState = 'ok' | 'found' | 'unread' | 'late' | 'stuck' | 'off' | 'unproven';
/** One look as a page shows it; only `ok` is green. */
export interface LookView {
  kind: string;
  state: LookState;
  /** When it was last made. */
  at: string | null;
  since: string | null;
  /** Why it could not be read, or what is wrong with the look itself. */
  why?: string;
  findings: { what: string; clears: string; since: string }[];
}

/** The looks at one base. */
export interface MachineView {
  base: string;
  here: boolean;
  looks: LookView[];
}

/** F-256-T18: how far an update is, or how it ended. */
export type RunState = 'updating' | 'looking' | 'back' | 'done' | 'undone' | 'failed';
export interface UpdateRun {
  id: number;
  unit: string;
  from: string;
  to: string;
  state: RunState;
  at: string;
  /** When the new commit was first seen to run. */
  arrived: string | null;
  ended: string | null;
  /** What did not work. */
  why: string | null;
}
export interface UnitView {
  id: string;
  name: string;
  running: string | null;
  newest: string | null;
  /** Since when main has newer code that passed. */
  behind: string | null;
  allowed: boolean;
  /** Whether the owner can start its update from the page. */
  startable: boolean;
  hold: string | null;
  look: LookView;
  last: (UpdateRun & { proven: boolean }) | null;
}
