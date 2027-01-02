// B-435-T04: the stuck card's words: the queue, then each reason with what would unstick it, grouped by cause.
import { queueName } from './queue-runs.ts';
import type { StuckReason } from './queue-store.ts';
import type { UndoableNeed } from './queue-undoable.ts';

/** The words the card needs, in either language. */
interface StuckWords {
  and: string;
  noneReady: string;
  stuckHead(queue: string): string;
  waitsOnPrerequisite(steps: string, on: string, many: boolean): string;
  heldByQueue(steps: string, queue: string, many: boolean): string;
  inPr(step: string, pr: number): string;
  night(step: string): string;
  release(step: string, on: string): string;
  skippedOnce(step: string, note: string): string;
  skippedTwice(step: string, note: string): string;
  undoable(step: string, need: UndoableNeed): string;
}

export function stuckCard(w: StuckWords, queue: number, reasons: readonly StuckReason[]): string {
  const list = (steps: string[]) =>
    steps.length > 1 ? `${steps.slice(0, -1).join(', ')} ${w.and} ${steps.at(-1)}` : steps[0]!;
  const groups = new Map<string, string[]>();
  const lines: (() => string)[] = [];
  const group = (key: string, step: string, line: (steps: string[]) => string) => {
    const g = groups.get(key);
    if (g) return void g.push(step);
    const steps = [step];
    groups.set(key, steps);
    lines.push(() => line(steps));
  };
  for (const r of reasons)
    if (r.kind === 'prerequisite')
      group(`on:${r.on}`, r.step, (s) => w.waitsOnPrerequisite(list(s), r.on, s.length > 1));
    else if (r.kind === 'queue')
      group(`queue:${r.queue}`, r.step, (s) => w.heldByQueue(list(s), queueName(r.queue), s.length > 1));
    else if (r.kind === 'pr') lines.push(() => w.inPr(r.step, r.pr));
    else if (r.kind === 'night') lines.push(() => w.night(r.step));
    else if (r.kind === 'release') lines.push(() => w.release(r.step, r.on));
    else if (r.kind === 'skipped')
      lines.push(() => (r.once ? w.skippedOnce(r.step, r.note) : w.skippedTwice(r.step, r.note)));
    else if (r.kind === 'undoable') lines.push(() => w.undoable(r.step, r.need));
    else lines.push(() => w.noneReady);
  return [w.stuckHead(queueName(queue)), ...lines.map((l) => `- ${l()}`)].join('\n');
}
