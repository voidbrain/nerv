/**
 * F-258-T10: what a backlog step really took, from NERV's own coding jobs and the merges of its pull requests. Two
 * figures, apart: the working time of the jobs, and the time from the start of a build to its merge, which is what an
 * estimate predicts (docs/backlog/estimates.md, "Estimate calibration"). What the evidence does not show has its
 * reason and is never 0. The keeper's reading of a project whose steps close without real hours is here too. Plain
 * TypeScript, no I/O.
 */
import type { Reading } from './keeper.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** This long without a job or a merge in any project, the agents did not work: a pause nobody recorded. */
const QUIET_HOURS = 3;
/** As workItems.estimation.minSamples of the harness: fewer samples say nothing. */
export const MIN_SAMPLES = 5;
/** The steps closed in this many days are what the keeper looks at. */
const LOOK_BACK_DAYS = 14;

export interface StepRun {
  step: string;
  started: number;
  ended: number;
  /** It came to its end: not stopped, not failed, not refused by its provider. */
  completed: boolean;
  /** It left a change; one that skipped its step did not. */
  changed: boolean;
  /** Its brief was to verify the step and close it. */
  verify: boolean;
  /** The pull request NERV knows for it. */
  pr: number | null;
}
export interface StepFile {
  id: string;
  prs: readonly { pr: number; note?: string }[];
}
export interface Evidence {
  /** When each merged pull request of the project was merged. */
  merged: ReadonlyMap<number, number>;
  /** The pull requests that hold the work of a step without a job of its own. */
  shared: ReadonlySet<number>;
  quiet: readonly (readonly [number, number])[];
  /** When NERV began to keep the jobs of its queues. */
  since: number;
}
export const UNKNOWN = ['outside', 'older', 'part-outside', 'no-build', 'several', 'not-merged', 'pause'] as const;
export type Unknown = (typeof UNKNOWN)[number];
export type StepActual = { known: true; workingHours: number; mergeHours: number } | { known: false; why: Unknown };

const round = (n: number) => Math.round(n * 100) / 100;
/** The notes of a pull request that planned, verified, closed or released a step. */
const NOT_ITS_BUILD = /clos|sweep|verif|plan|releas/i;
/** The notes of one that only wrote in the step's record, or took in the work of another. */
const RECORDS = /record|status|\bimplemented\b|joined|ready|check|externalMet/i;
const work = (step: StepFile) =>
  step.prs.filter(({ note = '' }) => !NOT_ITS_BUILD.test(note) && !RECORDS.test(note)).map((p) => p.pr);

export function sharedPullRequests(steps: readonly StepFile[], withJob: ReadonlySet<string>): Set<number> {
  return new Set(steps.filter((s) => !withJob.has(s.id)).flatMap(work));
}

export function quietTimes(times: readonly number[]): [number, number][] {
  const sorted = [...times].sort((a, b) => a - b);
  return sorted
    .slice(1)
    .map((to, i): [number, number] => [sorted[i]!, to])
    .filter(([from, to]) => to - from >= QUIET_HOURS * HOUR);
}

/** When the work of a finished job was merged; `closing` when it only came after the step's work was on main. */
function mergeOf(step: StepFile, run: StepRun, merged: Evidence['merged']): number | 'closing' | null {
  const own = run.pr === null ? undefined : merged.get(run.pr);
  if (own !== undefined) return own > run.ended ? own : 'closing';
  const times = (prs: number[]) => prs.flatMap((pr) => merged.get(pr) ?? []);
  const after = times(step.prs.filter((p) => !NOT_ITS_BUILD.test(p.note ?? '')).map((p) => p.pr)).filter(
    (t) => t > run.ended,
  );
  if (after.length) return Math.min(...after);
  return times(work(step)).some((t) => t < run.started) ? 'closing' : null;
}

export function stepActual(step: StepFile, runs: readonly StepRun[], evidence: Evidence): StepActual {
  const not = (why: Unknown): StepActual => ({ known: false, why });
  if (!runs.length) {
    const built = step.prs
      .filter((p) => !NOT_ITS_BUILD.test(p.note ?? ''))
      .flatMap((p) => evidence.merged.get(p.pr) ?? []);
    return not(built.length && Math.max(...built) < evidence.since ? 'older' : 'outside');
  }
  const builds = runs
    .filter((r) => r.completed && r.changed && !r.verify)
    .map((r) => ({ ...r, merge: mergeOf(step, r, evidence.merged) }))
    .filter((r) => r.merge !== 'closing')
    .sort((a, b) => a.started - b.started);
  if (!builds.length) return not('no-build');
  if (builds.some((b) => b.pr !== null && evidence.shared.has(b.pr))) return not('several');
  let end = 0;
  let mergeMs = 0;
  for (const b of builds) {
    if (typeof b.merge !== 'number') return not('not-merged');
    const { merge, started } = b;
    if (evidence.quiet.some(([from, to]) => from >= started && to <= merge)) return not('pause');
    // Two builds that wait together count once; the time from a merge to the next build is nobody's work.
    mergeMs += Math.max(0, merge - Math.max(started, end));
    end = Math.max(end, merge);
  }
  if (work(step).some((pr) => (evidence.merged.get(pr) ?? 0) > end)) return not('part-outside');
  const last = builds.at(-1)!;
  const worked = [...builds, ...runs.filter((r) => !r.completed && r.started < last.started)];
  const workingMs = worked.reduce((sum, r) => sum + r.ended - r.started, 0);
  return { known: true, workingHours: round(workingMs / HOUR), mergeHours: round(mergeMs / HOUR) };
}

export interface Sample {
  kind: string;
  estimate: number;
  workingHours: number;
  mergeHours: number;
}
export interface Ratio {
  kind: string;
  size: string;
  samples: number;
  /** The middle of real to estimated hours, start to merge and working time; null with too few samples. */
  merge: number | null;
  working: number | null;
}

const middle = (values: number[]): number | null => {
  if (values.length < MIN_SAMPLES) return null;
  const s = values.sort((a, b) => a - b);
  const m = s.length >> 1;
  return round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
};

export function ratios(samples: readonly Sample[], sizeOf: (hours: number) => string): Ratio[] {
  const groups = new Map<string, Sample[]>();
  for (const s of samples) {
    const key = `${s.kind} ${sizeOf(s.estimate)}`;
    groups.set(key, [...(groups.get(key) ?? []), s]);
  }
  return [...groups]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, own]) => ({
      kind: key.slice(0, key.indexOf(' ')),
      size: key.slice(key.indexOf(' ') + 1),
      samples: own.length,
      merge: middle(own.map((s) => s.mergeHours / s.estimate)),
      working: middle(own.map((s) => s.workingHours / s.estimate)),
    }));
}

/** The project's own word on the steps whose real hours are not known: how many for each reason, up to a day. */
export const REAL_HOURS = 'docs/work/real-hours.json';

/** The lines of a project's step files that `hoursReading` needs, for `git grep -E`. */
export const HOURS_LINES = '^  "(status|category)":|^    "(reviewed|actualAgentHours|actualDays)":|No actual:';

/**
 * What the lines `git grep` found say: whether the steps closed lately have their real hours, or why not. The project
 * said why for the steps closed up to `through`.
 */
export function hoursReading(lines: string, now: Date, through = ''): Reading {
  const steps = new Map<string, Record<string, string>>();
  for (const line of lines.split('\n')) {
    const m = /\/([BF]-\d{3}-T\d{2})\.json:(.*)$/.exec(line);
    if (!m) continue;
    const step = steps.get(m[1]!) ?? {};
    steps.set(m[1]!, step);
    const field = /^ {2,4}"(status|category|reviewed|actualAgentHours|actualDays)": "?([^",]*)/.exec(m[2]!);
    if (field) step[field[1]!] = field[2]!;
    if (m[2]!.includes('No actual:')) step['said'] = 'yes';
  }
  if (!steps.size) return { unread: 'The project shows no steps.' };
  const from = now.getTime() - LOOK_BACK_DAYS * DAY;
  const closed = [...steps.values()].filter(
    (s) => s['status'] === 'closed' && s['category'] !== 'owner-check' && Date.parse(s['reviewed'] ?? '') >= from,
  );
  const silent = closed.filter(
    (s) => !s['actualAgentHours'] && !s['actualDays'] && !s['said'] && s['reviewed']! > through,
  );
  if (closed.length < MIN_SAMPLES || silent.length * 2 <= closed.length) return { found: [] };
  return {
    found: [
      {
        subject: 'hours',
        what: `${silent.length} of the ${closed.length} steps closed in the last ${LOOK_BACK_DAYS} days have no real hours and do not say why.`,
        clears: 'Most of them have their real hours, or say why these are not known.',
      },
    ],
  };
}
