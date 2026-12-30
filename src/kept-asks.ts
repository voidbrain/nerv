import type { Lang } from './lang.ts';
import type { ChatReply } from './runtime-api.ts';

/**
 * F-142-T04: what leaves for Telegram and for another base asks here first whether its request is kept on this computer
 * (`keptHere` in src/kept-here.ts). When that cannot be read it counts as kept.
 */
export type AsksKept = (ids: string[], to?: 'telegram') => string[] | Promise<string[]>;
/** The most that one question to the store takes. */
const PAGE = 200;
export async function keptOf(kept: AsksKept | undefined, ids: string[], to?: 'telegram'): Promise<string[]> {
  const asked = [...new Set(ids)].filter(Boolean);
  try {
    if (!kept) return asked;
    const found: string[] = [];
    for (let at = 0; at < asked.length; at += PAGE) found.push(...(await kept(asked.slice(at, at + PAGE), to)));
    return found;
  } catch {
    return asked;
  }
}

declare const asked: unique symbol;
/**
 * A text that may leave for Telegram. Only `own` and `asks` make one, so a sender that asks nothing does not compile.
 * `here`: only by this base's own bot, because it has the words of a picture that was sent to that bot.
 */
export type Leaves = { readonly text: string; readonly here?: true; readonly [asked]: true };
/** NERV's own words, with none of a request; or, with `here`, a text that was asked before and kept its answer. */
export const own = (text: string, here?: true): Leaves => ({ text, ...(here ? { here } : {}) }) as Leaves;
/** The words of these requests (or of their cards), or `instead` when one of them is kept here. */
export async function asks(
  store: { keptHere?: AsksKept },
  ids: string[],
  text: string,
  instead: string,
): Promise<Leaves> {
  const kept = store.keptHere?.bind(store);
  if ((await keptOf(kept, ids, 'telegram')).length) return own(instead);
  return own(text, (await keptOf(kept, ids)).length ? true : undefined);
}
/** A text that another base may show on its own Telegram; only `forRelay` makes one. */
export type Relayed = string & { readonly relayed: unique symbol };
export const forRelay = (said: Leaves): Relayed | undefined => (said.here ? undefined : (said.text as Relayed));

const ref = (ids: string[]) => {
  const id = ids.find(Boolean);
  return id ? ` S-${id.slice(0, 4).toUpperCase()}` : '';
};
const WORDS = {
  it: {
    card: (tool: string) => `Una scheda ti aspetta sulla dashboard: ${tool}.`,
    answer: (ids: string[]) =>
      `La risposta${ref(ids) && ` a${ref(ids)}`} riguarda un'immagine: leggila sulla dashboard.`,
    base: (ids: string[]) =>
      `La risposta${ref(ids) && ` a${ref(ids)}`} riguarda un'immagine: leggila sulla base principale.`,
    title: 'il titolo è sulla dashboard',
  },
  en: {
    card: (tool: string) => `A card waits for you on the dashboard: ${tool}.`,
    answer: (ids: string[]) =>
      `The answer${ref(ids) && ` to${ref(ids)}`} is about a picture: read it on the dashboard.`,
    base: (ids: string[]) => `The answer${ref(ids) && ` to${ref(ids)}`} is about a picture: read it on the main base.`,
    title: 'the title is on the dashboard',
  },
};
export const keptWords = (language: Lang) => WORDS[language];

/** The requests whose words are in a reply: its own, and those a command read. */
export const repliedFrom = (reply: Pick<ChatReply, 'sortieId' | 'about'>): string[] => [
  reply.sortieId,
  ...(reply.about ?? []),
];
/** A decision without what the action gave back. */
export const bareDecision = <T extends { error?: string; result?: unknown; notRun?: true }>(decided: T) => {
  const { result: _, notRun: __, error, ...rest } = decided;
  return error === undefined ? rest : { ...rest, error: 'see the dashboard.' };
};
