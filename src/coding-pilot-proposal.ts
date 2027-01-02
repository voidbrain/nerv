/**
 * F-193-T17: the coding pilot NERV proposes for a step, and the reason in a sentence. It follows the step's size, files
 * and capabilities, then what each pilot finished before. A local model is proposed only for a kind it passed
 * (F-126-T13, F-126-T14); a job that failed on one goes back with its reason and never to a paid model by itself.
 * Plain TypeScript, no I/O: the caller passes the pilots, the history and the kinds the local models passed.
 */
import type { CodingPilot } from './coding-pilots.ts';

export type StepKind = CodingPilot['takes'][number];

/** A step as the proposal reads it. `failed` names the pilot of the job that failed, and why. */
export interface ProposalStep {
  size: 'small' | 'medium' | 'large';
  files: readonly string[];
  capabilities?: readonly string[];
  failed?: { pilot: string; reason: string };
}

/** What a pilot finished before: runs, those that finished, repeats, tokens and minutes in all. */
export interface PilotHistory {
  runs: number;
  finished: number;
  repeats: number;
  tokens: number;
  minutes: number;
}

export interface PilotProposal {
  pilot: CodingPilot | null;
  kind: StepKind;
  why: string;
}

const TEXT = /\.(md|txt|json)$/;
const PAGE = /^web\/|\.(html|css|scss)$/;

/** The kind of a step from its capabilities, its files and its size. */
export function stepKind(step: Pick<ProposalStep, 'size' | 'files' | 'capabilities'>): StepKind {
  if (step.capabilities?.includes('read-only')) return 'explain';
  if (step.capabilities?.includes('review')) return 'review';
  if (step.size === 'large') return 'architecture';
  if (step.files.some((f) => PAGE.test(f))) return 'interface';
  if (step.size === 'small' && step.files.every((f) => TEXT.test(f))) return 'repair';
  return 'ordinary';
}

const rate = (h: PilotHistory | undefined) => (h && h.runs > 0 ? h.finished / h.runs : 0);

export function proposePilot(
  step: ProposalStep,
  pilots: readonly CodingPilot[],
  known: { history?: Readonly<Record<string, PilotHistory>>; passedLocal?: readonly StepKind[] } = {},
): PilotProposal {
  const kind = stepKind(step);
  const local = (p: CodingPilot) => p.runner === 'opencode-local';
  const failedPilot = step.failed && pilots.find((p) => p.id === step.failed!.pilot);
  if (step.failed && failedPilot && local(failedPilot))
    return {
      pilot: null,
      kind,
      why: `${failedPilot.name} failed this ${kind} step (${step.failed.reason}): it goes back to the queue with that reason, and no paid model takes it by itself.`,
    };

  const fits = pilots.filter(
    (p) =>
      p.takes.includes(kind) &&
      p.id !== step.failed?.pilot &&
      (!local(p) || known.passedLocal?.includes(kind) === true),
  );
  const { history = {} } = known;
  const ranked = [...fits].sort(
    (a, b) =>
      rate(history[b.id]) - rate(history[a.id]) ||
      (history[a.id]?.repeats ?? 0) - (history[b.id]?.repeats ?? 0) ||
      (history[a.id]?.tokens ?? 0) - (history[b.id]?.tokens ?? 0) ||
      (history[a.id]?.minutes ?? 0) - (history[b.id]?.minutes ?? 0),
  );
  const pilot = ranked[0] ?? null;
  if (!pilot) return { pilot: null, kind, why: `No pilot is offered for a ${step.size} ${kind} step: choose one.` };

  const h = history[pilot.id];
  const past = h && h.runs > 0 ? ` It finished ${h.finished} of ${h.runs} before, with ${h.repeats} repeats.` : '';
  const again = step.failed ? ` ${step.failed.pilot} failed it (${step.failed.reason}).` : '';
  return {
    pilot,
    kind,
    why: `A ${step.size} step over ${step.files.length} file${step.files.length === 1 ? '' : 's'} is a ${kind} step: ${pilot.name} takes those.${past}${again}`,
  };
}
