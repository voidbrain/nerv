/** F-241-T06: what src/review-gate.ts answers. Its own file: the web app reads src/queue-land.ts, and the gate knows the server. */
export interface MayLand {
  /** APPROVE: it may land. CHANGES: somebody asked for changes. NONE: it has no approval that counts. */
  verdict: 'APPROVE' | 'CHANGES' | 'NONE';
  /** The commit this was said of; null when it could not be read. */
  head: string | null;
  /** Why it may not land; null when it may. */
  why?: string | null;
}
