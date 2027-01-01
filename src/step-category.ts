// The kinds of step (moved from src/live-index.ts, which re-exports them, to keep that file short).

/** F-164-T03: the step categories of project-harness 12.1.0 (F-127). */
export const STEP_CATEGORIES = [
  'code',
  'docs',
  'research',
  'evaluation',
  'owner-check',
  'night-run',
  'purchase',
  'hardware',
] as const;
export const OWNER_CATEGORIES: ReadonlySet<string> = new Set(['owner-check', 'purchase', 'hardware']);
