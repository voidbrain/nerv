import type { Effect } from './policy.ts';
import type { VerdictAsk } from './kaji-link.ts';
import type { ExtraSeatSpec, PeerSeat } from './runtime-api.ts';
import type { SeatPool } from './seat-pool.ts';
import { STARTS_CODING_JOB } from './store-sorties.ts';

/** The judge of another of the owner's bases; `start` sends it the action. */
export interface BaseJudge {
  shadow: boolean;
  start: (ask: VerdictAsk) => PeerSeat;
}

const LEFT_OUT = {
  cloud: {
    it: 'Un giudice su Claude o un altro cloud non è stato consultato.',
    en: 'A judge on Claude or another cloud was not asked.',
  },
  base: {
    it: "Un giudice su un'altra tua base non è stato consultato.",
    en: 'A judge on another of your bases was not asked.',
  },
  why: {
    it: "Il motivo: hai scelto Locale, o riguarda un'immagine.",
    en: 'The reason: you chose Local, or it is about a picture.',
  },
  leaves: {
    it: "Se approvi l'azione, quello che contiene esce da questo computer.",
    en: 'If you approve the action, what it holds leaves this computer.',
  },
  decide: { it: 'Decidi tu.', en: 'You decide.' },
};

/**
 * F-025-T02: the judges beside Casper to ask about one action. For a question sent as Local (F-011-T20) or about a
 * picture (F-142-T04), none in a cloud and none on another base; when one of those left out can say no, `leftOut` is
 * what the owner reads on the card that then waits for him.
 */
export function cloudJudges(
  at: { pool: SeatPool; timeoutMs: number } | undefined,
  attached: ExtraSeatSpec[],
  bases: BaseJudge[],
  action: { tool: string; effect: Effect; cloudAllowed: boolean; asLocal: boolean },
  language: () => 'it' | 'en',
): { ask: ExtraSeatSpec[]; bases: BaseJudge[]; leftOut?: string } {
  const picked = (at?.pool.pick(action).picked ?? []).map((entry): ExtraSeatSpec => ({
    seat: entry.id,
    shadow: entry.shadow ?? true,
    timeoutMs: at!.timeoutMs,
    ask: (ask, signal) => at!.pool.ask(entry, ask, signal),
  }));
  // A judge attached by the program does not say where it runs, so it counts as one in a cloud.
  const all = [...attached, ...picked];
  if (!action.asLocal) return { ask: all, bases };
  const out = [
    ...(all.some((s) => s.shadow === false) ? [LEFT_OUT.cloud] : []),
    ...(bases.some((s) => !s.shadow) ? [LEFT_OUT.base] : []),
  ];
  if (!out.length) return { ask: [], bases: [] };
  const lang = language();
  // A mail, an action on another base, a coding job, whose text goes to the model that writes the code.
  const leaves = !['read', 'write-local'].includes(action.effect) || STARTS_CODING_JOB.has(action.tool);
  const said = [...out, LEFT_OUT.why, ...(leaves ? [LEFT_OUT.leaves] : []), LEFT_OUT.decide];
  return { ask: [], bases: [], leftOut: said.map((line) => line[lang]).join(' ') };
}
