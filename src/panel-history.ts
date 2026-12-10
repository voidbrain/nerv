/**
 * F-189-T01: the task panel's history of the steps it showed, for its Back and Forward buttons, as a browser's:
 * opening a step adds an entry (dropping what was ahead after a Back), Back and Forward move through them and stop at
 * either end; the panel starts a new one when it closes. Plain TypeScript, no framework.
 */
export interface PanelHistory {
  readonly entries: readonly string[];
  readonly at: number;
  readonly current: string | null;
  readonly canBack: boolean;
  readonly canForward: boolean;
}

const make = (entries: readonly string[], at: number): PanelHistory => ({
  entries,
  at,
  current: entries[at] ?? null,
  canBack: at > 0,
  canForward: at < entries.length - 1,
});

export const EMPTY_HISTORY: PanelHistory = make([], -1);

export function visit(h: PanelHistory, id: string): PanelHistory {
  if (h.current === id) return h;
  return make([...h.entries.slice(0, h.at + 1), id], h.at + 1);
}

export function back(h: PanelHistory): PanelHistory {
  return h.canBack ? make(h.entries, h.at - 1) : h;
}

export function forward(h: PanelHistory): PanelHistory {
  return h.canForward ? make(h.entries, h.at + 1) : h;
}
