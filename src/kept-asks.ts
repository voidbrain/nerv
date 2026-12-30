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

/** A text that may leave. Only `own` and `asks` make one, so a sender that asks nothing does not compile. */
export type Leaves = string & { readonly leaves: unique symbol };
/** NERV's own words, with none of a request. */
export const own = (text: string): Leaves => text as Leaves;
/** The words of these requests (or of their cards), or `instead` when one of them is kept here. */
export const asks = async (
  store: { keptHere?: AsksKept },
  ids: string[],
  text: string,
  instead: string,
): Promise<Leaves> => ((await keptOf(store.keptHere?.bind(store), ids, 'telegram')).length ? instead : text) as Leaves;

const WORDS = {
  it: {
    card: (tool: string) => `Una scheda ti aspetta sulla dashboard: ${tool}.`,
    answer: 'La risposta ti aspetta sulla dashboard.',
    base: 'Leggilo sulla base principale.',
    title: 'il titolo è sulla dashboard',
  },
  en: {
    card: (tool: string) => `A card waits for you on the dashboard: ${tool}.`,
    answer: 'The answer waits for you on the dashboard.',
    base: 'Read it on the main base.',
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
