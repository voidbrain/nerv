/** F-258-T10: what the live index says of a step's real hours, held against its first estimate. Plain TypeScript, no I/O. */
export interface RealHours {
  actualHours: number | null;
  /** Its first estimate, kept when closing set the hours left to 0; absent or null: not served, or none. */
  firstHours?: number | null;
  /** Its hours come from closed steps like it, so no ratio corrects them again. */
  hoursFrom?: 'samples';
}

const hours = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export const realHours = (n: Record<string, unknown>): RealHours => ({
  actualHours: hours(n['actualHours']),
  firstHours: hours(n['firstHours']),
  ...(n['hoursFrom'] === 'samples' ? { hoursFrom: 'samples' } : {}),
});

/** The working time a finished step took: measured, else what its estimate stands for. */
export const doneHours = (n: RealHours & { agentHours: number | null }, ratio: number): number =>
  n.actualHours ?? (n.agentHours || (n.firstHours ?? 0) * ratio);
