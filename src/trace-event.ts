/**
 * F-130-T26: a sortie event as the live feed loads it for the Comms trace, and how many trace lines are kept. Its own
 * tiny module so the feed, in the initial bundle, does not pull in the trace's wording (src/comms-trace.ts).
 */

/** One event of a sortie, as GET /api/sorties/<id>/events sends it, with the sortie it belongs to. */
export interface TraceEvent {
  sortieId: string;
  sequence: number;
  kind: string;
  created: string;
  payload?: unknown;
}

/** At most this many lines are kept, as live.js. */
export const TRACE_KEEP = 300;
