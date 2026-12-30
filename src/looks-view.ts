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
