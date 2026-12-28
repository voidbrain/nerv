import type { Turn } from './misato.ts';

/** An earlier exchange as the prompt writes it. */
export const earlierItem = (t: Turn): Turn => ({
  ...(t.source ? { source: t.source } : {}),
  ...(t.tainted ? { tainted: true } : {}),
  request: t.request.slice(0, 1000),
  ...(t.reply ? { reply: t.reply.slice(0, 1000) } : {}),
  ...(t.actions?.length ? { actions: t.actions.slice(0, 10) } : {}),
});
/** The memory share of the LCL when the history is sized by the window (what 40% of the local budget was). */
export const MEMORY_CHARS = 2400;
/** Room kept inside the history budget for the two named lines of a clarification turn. */
const NAMED_MARGIN = 2200;
/** The newest exchanges that fit `chars` as the prompt writes them (`keep`) and the older ones that do not (`older`,
    oldest first): the caller summarises those, so they are not silently dropped. */
export function splitEarlier(context: Turn[], chars: number): { keep: Turn[]; older: Turn[] } {
  let used = 0;
  let at = context.length;
  while (at > 0) {
    const n = JSON.stringify(earlierItem(context[at - 1]!)).length + 1;
    if (used + n > Math.max(0, chars - NAMED_MARGIN)) break;
    used += n;
    at--;
  }
  return { keep: context.slice(at), older: context.slice(0, at) };
}

/** F-250-T02: the tokens of the cached prefix (instructions, tool index, rules) the history must leave room for. */
const PREFIX_TOKENS = 4000;
const DEFAULT_REPLY_TOKENS = 1024;
const CHARS_PER_TOKEN = 3;
/** The known window of the cloud models Misato may use. */
export const CLOUD_WINDOW_TOKENS = 200_000;
/** Ollama's own default when a route sets no `num_ctx`. */
export const OLLAMA_DEFAULT_WINDOW = 4096;
const MIN_HISTORY_CHARS = 4000;

/** Characters of earlier exchanges a window has room for: half of what the prefix and the reply leave, the rest is for
    memory, the steps and the request. */
export function historyChars(windowTokens: number, replyTokens = DEFAULT_REPLY_TOKENS): number {
  const room = windowTokens - PREFIX_TOKENS - replyTokens;
  return Math.max(MIN_HISTORY_CHARS, Math.floor((room * CHARS_PER_TOKEN) / 2));
}

const SYSTEM =
  'You keep the memory of a chat between an owner and their assistant. Write a short summary (at most 120 words, plain text, the language of the chat) of what was asked, decided and left open. Keep names, numbers and open questions. Reply with the summary only.';
const line = (t: Turn) => `Owner: ${t.request.slice(0, 600)}${t.reply ? `\nAssistant: ${t.reply.slice(0, 600)}` : ''}`;

/** The history for a route's window: what fits, and a local summary of what does not (none when `ask` is absent or
    fails: that is logged, and the older exchanges are left out). */
export async function sizeHistory(
  context: Turn[] | undefined,
  windowTokens: number,
  replyTokens: number | undefined,
  ask?: (system: string, prompt: string) => Promise<string>,
): Promise<{ historyChars: number; keep: Turn[]; summary?: string }> {
  const room = historyChars(windowTokens, replyTokens);
  const { keep, older } = splitEarlier(context ?? [], room);
  if (!older.length || !ask) return { historyChars: room, keep };
  try {
    const summary = await summaries.summarize(older, ask);
    return { historyChars: room, keep, ...(summary ? { summary } : {}) };
  } catch (e) {
    console.error(`The rolling summary failed: ${e instanceof Error ? e.message : String(e)}`);
    return { historyChars: room, keep };
  }
}

/** The rolling summary of a conversation's older exchanges, kept in this process by the newest exchange it covers: the
    next turn adds only what is new to the last one. Local-only: `ask` must run a local model. */
export class RollingSummaries {
  private readonly bySource = new Map<string, string>();
  private static readonly MAX = 200;

  async summarize(
    older: Turn[],
    ask: (system: string, prompt: string) => Promise<string>,
  ): Promise<string | undefined> {
    for (let i = older.length; i > 0; i--) {
      const source = older[i - 1]!.source;
      const known = source ? this.bySource.get(source) : undefined;
      if (known === undefined) continue;
      if (i === older.length) return known;
      return this.extend(known, older.slice(i), older, ask);
    }
    return this.extend('', older, older, ask);
  }

  private async extend(
    previous: string,
    fresh: Turn[],
    older: Turn[],
    ask: (system: string, prompt: string) => Promise<string>,
  ): Promise<string | undefined> {
    const text = (
      await ask(
        SYSTEM,
        `${previous ? `Summary so far:\n${previous}\n\n` : ''}New exchanges:\n${fresh.map(line).join('\n\n')}`,
      )
    )
      .trim()
      .slice(0, 1500);
    if (!text) return previous || undefined;
    const source = older.at(-1)?.source;
    if (source) {
      if (this.bySource.size >= RollingSummaries.MAX) this.bySource.delete(this.bySource.keys().next().value!);
      this.bySource.set(source, text);
    }
    return text;
  }
}
const summaries = new RollingSummaries();
