/**
 * F-258-T10: new hours for the open steps of a project, from the working time of closed steps like them: the same kind
 * and size, by their first estimate. The project's own samples come first; with too few of them, those of all projects,
 * which also answers a project or an idea with no hours of its own; with too few of those, nothing. Plain TypeScript,
 * no I/O.
 */
import { MIN_SAMPLES } from './step-actuals.ts';

export interface MeasuredStep {
  project: string;
  kind: string;
  /** Its first estimate, in hours. */
  estimate: number;
  workingHours: number;
}
export interface OpenStep {
  id: string;
  kind: string;
  /** Its first estimate, which says its size; null when it never had one. */
  first: number | null;
  /** The size its record says, for a step without hours. */
  size: string;
  /** The hours left as they stand. */
  hours: number | null;
  /** The hours before they were first counted from closed steps, when they were. */
  planned?: number | undefined;
}
export interface NewHours {
  id: string;
  kind: string;
  size: string;
  old: number | null;
  /** What it was planned with, when its hours were counted from closed steps before. */
  planned?: number;
  new: number;
  samples: number;
  from: 'project' | 'all';
}
export interface HoursProposal {
  lines: NewHours[];
  /** Open steps with too few closed steps like them. */
  few: number;
  /** The hours left, as they stand and with the new ones. */
  before: number;
  after: number;
}

/** Hours in steps of three minutes, never under one: finer than quarters, or every step would be the same. */
export const roundHours = (hours: number): number => Math.max(1, Math.round(hours * 20)) / 20;

/** More hours than it was planned with change the owner's plan: the owner says yes to them. */
export function isRise(line: Pick<NewHours, 'old' | 'planned' | 'new'>): boolean {
  const planned = line.planned ?? line.old;
  return planned !== null && line.new > planned;
}

export const middle = (values: readonly number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export function propose(
  project: string,
  open: readonly OpenStep[],
  measured: readonly MeasuredStep[],
  sizeOf: (hours: number) => string,
): HoursProposal {
  const out: HoursProposal = { lines: [], few: 0, before: 0, after: 0 };
  for (const step of open) {
    const size = step.first === null ? step.size : sizeOf(step.first);
    const all = measured.filter((m) => m.kind === step.kind && sizeOf(m.estimate) === size);
    const own = all.filter((m) => m.project === project);
    const samples = own.length >= MIN_SAMPLES ? own : all;
    out.before += step.hours ?? 0;
    if (samples.length < MIN_SAMPLES) {
      out.few += 1;
      out.after += step.hours ?? 0;
      continue;
    }
    const hours = roundHours(
      step.first === null
        ? middle(samples.map((s) => s.workingHours))
        : step.first * middle(samples.map((s) => s.workingHours / s.estimate)),
    );
    out.after += hours;
    if (hours === step.hours) continue;
    const from = samples === own ? 'project' : 'all';
    const { id, kind, hours: old, planned } = step;
    const before = planned === undefined ? {} : { planned };
    out.lines.push({ id, kind, size, old, ...before, new: hours, samples: samples.length, from });
  }
  // Sums of twentieths, without the noise of binary fractions.
  out.before = Math.round(out.before * 100) / 100;
  out.after = Math.round(out.after * 100) / 100;
  return out;
}
