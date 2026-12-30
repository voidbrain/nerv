/** F-258-T10: what the live index says of a step's real hours, held against its first estimate. Plain TypeScript, no I/O. */
export interface RealHours {
  actualHours: number | null;
  /** Its first estimate, kept when closing set the hours left to 0; absent or null: not served, or none. */
  firstHours?: number | null;
  /** Its hours come from closed steps like it, so no ratio corrects them again. */
  hoursFrom?: 'samples';
  /** The first day its hours were counted that way, and its hours left until then (null: it had none). */
  hoursRecount?: { on: string; before: number | null };
}

const hours = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function realHours(n: Record<string, unknown>): RealHours {
  const again = n['hoursRecount'] as { on?: unknown; before?: unknown } | null | undefined;
  const on = typeof again?.on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(again.on) ? again.on : null;
  return {
    actualHours: hours(n['actualHours']),
    firstHours: hours(n['firstHours']),
    ...(n['hoursFrom'] === 'samples' ? { hoursFrom: 'samples' } : {}),
    ...(on ? { hoursRecount: { on, before: hours(again?.before) } } : {}),
  };
}

/** The working time a finished step took: measured, else what its estimate stands for, unless that comes from samples. */
export const doneHours = (n: RealHours & { agentHours: number | null }, ratio: number): number =>
  n.actualHours ??
  (n.agentHours && n.hoursFrom === 'samples' ? n.agentHours : (n.agentHours || (n.firstHours ?? 0)) * ratio);
