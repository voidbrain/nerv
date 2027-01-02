/**
 * F-256-T30: what the look from outside NERV (src/silent-look.ts) leaves, for the roles table (src/role-times.ts), which the
 * page reads too: nothing here runs only on a machine. Plain TypeScript.
 */

/** The keepers do a round every hour; none for longer than this is silence, unless NERV answers and was only asleep. */
export const SILENT_MS = 3_600_000;

/** The reason in the roles table; its Italian is in src/notice-italian.ts. */
export const SILENT_WHY = 'NERV did no round for an hour';

/** The last look, kept in a file beside NERV's base, which the look never writes. */
export interface SilentRun {
  at: string;
  silent: boolean;
  /** The newest round NERV had done; null when none is known. */
  last: string | null;
  /** When the owner was told of this silence last. */
  told?: string;
  /** NERV answered with that last round already old: since when. Still so at a later look, it is silent. */
  doubt?: string;
}

const isDate = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

/** The file's text as a look; undefined when it is none. */
export function silentRun(text: string): SilentRun | undefined {
  let v: Record<string, unknown> | null;
  try {
    v = JSON.parse(text) as Record<string, unknown> | null;
  } catch {
    // A file that is no JSON is no look: the roles table then says that the last run is not known.
    return undefined;
  }
  if (!v || !isDate(v['at']) || typeof v['silent'] !== 'boolean') return undefined;
  return {
    at: v['at'],
    silent: v['silent'],
    last: isDate(v['last']) ? v['last'] : null,
    ...(isDate(v['told']) ? { told: v['told'] } : {}),
    ...(isDate(v['doubt']) ? { doubt: v['doubt'] } : {}),
  };
}
