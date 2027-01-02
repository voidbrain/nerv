import type { ChoiceSurface, Surface, SurfaceAnswer } from '@voidbrain/bricks/contract';
import { notDecided, PRESS_WORDS } from './late-decision.ts';
import type { StoreApi } from './runtime.ts';
import type { Button } from './telegram.ts';

/**
 * Taps on Telegram that pick from a few choices: a question from the inbox (F-193-T06), and the Spear's confirmation.
 * The channel has checked that the owner tapped.
 */
interface Tap {
  data?: string;
  message?: { reply_markup?: { inline_keyboard?: Button[][] } };
}
/** The short note on the button, the message that follows, and whether the buttons go. */
export interface TapResult {
  toast: string;
  said?: string;
  done: boolean;
}

const WORDS = {
  en: { chosen: 'You chose', already: 'Already answered.', kept: 'Done.', not: 'Not applied' },
  it: { chosen: 'Hai scelto', already: 'Ha già una risposta.', kept: 'Fatto.', not: 'Non applicato' },
};

/** A button for each choice of a question that still waits; none where a tap could not say the whole answer. */
export function questionButtons(item: { id: string; surface?: Surface; answer?: SurfaceAnswer | null }): {
  buttons?: Button[][];
} {
  if (item.surface?.component !== 'nerv-choice-card' || item.answer) return {};
  const { multiple, allowOther, options } = (item.surface as ChoiceSurface).props;
  // Telegram takes 64 bytes: the item's id and a short option id.
  if (multiple || allowOther || !options.every((o) => /^[a-z0-9_-]{1,24}$/.test(o.id))) return {};
  return { buttons: options.map((o) => [{ text: o.label, callback_data: `q:${item.id}:${o.id}` }]) };
}

/** Undefined when the tap is another button's. */
export async function choiceTap(q: Tap, store: StoreApi): Promise<TapResult | undefined> {
  const data = q.data ?? '';
  const asked = /^q:([a-f0-9-]{36}):([a-z0-9_-]{1,24})$/.exec(data);
  if (asked) {
    const w = WORDS[store.language?.() === 'it' ? 'it' : 'en'];
    const label = q.message?.reply_markup?.inline_keyboard?.flat().find((b) => b.callback_data === data)?.text;
    try {
      const result = await store.inboxAnswer?.(asked[1]!, { optionIds: [asked[2]!], other: null });
      if (result?.ok) return { toast: w.kept, said: `${w.chosen}: ${label ?? asked[2]}`, done: true };
      if (result?.error === 'answered')
        return {
          toast: w.already,
          said: result.reason === 'Already answered.' ? w.already : result.reason,
          done: true,
        };
      return { toast: `${w.not}.`, ...(result ? { said: result.reason } : {}), done: false };
    } catch (e) {
      // B-651-T02: out of time, or lost on the way: it may have been taken.
      const language = store.language?.() === 'it' ? 'it' : 'en';
      const why = notDecided(e, language);
      if (why !== undefined) return { toast: `${w.not}.`, said: `${w.not}: ${why}`, done: false };
      const { unsure } = PRESS_WORDS[language];
      return { toast: unsure, said: unsure, done: false };
    }
  }
  const spear = /^spear:(confirm|cancel):([a-f0-9-]{36})$/.exec(data);
  if (!spear) return undefined;
  if (spear[1] === 'cancel') return { toast: 'Cancelled.', said: 'Spear cancelled.', done: true };
  if (!store.spear) return { toast: 'Spear unavailable.', done: false };
  const ended = !!(await store.spear(spear[2]!, 'telegram:/spear'))?.ended;
  const ref = `S-${spear[2]!.slice(0, 4).toUpperCase()}`;
  return {
    toast: ended ? 'It had already ended.' : 'Stopped.',
    said: ended ? `${ref} had already ended.` : `🔱 Stopped ${ref}.`,
    done: true,
  };
}
