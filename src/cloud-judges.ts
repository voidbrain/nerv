import type { Effect } from './policy.ts';
import type { ExtraSeatSpec } from './runtime-api.ts';
import type { SeatPool } from './seat-pool.ts';

/**
 * F-025-T02: the cloud judges to ask about one action. F-011-T20: none for a question sent as Local; when one of those left
 * out can say no, `leftOut` is what the owner reads on the card that then waits for him.
 */
export function cloudJudges(
  at: { pool: SeatPool; timeoutMs: number } | undefined,
  attached: ExtraSeatSpec[],
  action: { tool: string; effect: Effect; cloudAllowed: boolean; asLocal: boolean },
  language: () => 'it' | 'en',
): { ask: ExtraSeatSpec[]; leftOut?: string } {
  const picked = (at?.pool.pick(action).picked ?? []).map((entry): ExtraSeatSpec => ({
    seat: entry.id,
    shadow: entry.shadow ?? true,
    timeoutMs: at!.timeoutMs,
    ask: (ask, signal) => at!.pool.ask(entry, ask, signal),
  }));
  // A judge attached by the program does not say where it runs, so it counts as one in a cloud.
  const all = [...attached, ...picked];
  if (!action.asLocal) return { ask: all };
  if (all.every((s) => s.shadow !== false)) return { ask: [] };
  return {
    ask: [],
    leftOut:
      language() === 'it'
        ? 'Un giudice su Claude o un altro cloud non è stato consultato, perché hai scelto Locale. Decidi tu.'
        : 'A judge on Claude or another cloud was not asked, because you chose Local. You decide.',
  };
}
