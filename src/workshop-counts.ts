/**
 * F-164-T49: the Workshop's counter line: open steps and their remaining hours in the whole graph, in what the
 * filters and the area pick leave shown, and in the selection. Steps to verify (F-164-T59) are counted apart, never
 * as work to start; done steps are not counted. No framework.
 */
import { toVerify } from './workshop-cards.ts';

export interface Count {
  steps: number;
  hours: number;
  verify: number;
}

interface Counted {
  id: string;
  state: string;
  status?: string;
  remainingHours: number | null;
}

function count(nodes: readonly Counted[]): Count {
  let steps = 0;
  let verify = 0;
  let hours = 0;
  for (const n of nodes) {
    if (n.state === 'done') continue;
    if (toVerify(n)) verify++;
    else {
      steps++;
      hours += n.remainingHours ?? 0;
    }
  }
  return { steps, hours: Math.round(hours * 10) / 10, verify };
}

/** The three counts; `selected` is null when nothing is selected. */
export function workshopCounts(
  all: readonly Counted[],
  shown: readonly Counted[],
  selectedIds: readonly string[] | null,
): { total: Count; shown: Count; selected: Count | null } {
  const picked = new Set(selectedIds ?? []);
  return {
    total: count(all),
    shown: count(shown),
    selected: picked.size ? count(all.filter((n) => picked.has(n.id))) : null,
  };
}
