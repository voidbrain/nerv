// The RPC schemas, built for the web app too, read this file: it must not import the planner, not even a type.
/** An earlier exchange in the same conversation (Telegram chat, CLI…), so a short follow-up like "yes" has its question. */
export interface Turn {
  request: string;
  reply?: string;
  actions?: string[];
  source?: string;
  tainted?: boolean;
  /** F-011-T20: the owner sent it as Local: no cloud model and no other base is told of it. */
  local?: true;
  /** F-154-T08: another base asked it, or answered in it. */
  peer?: true;
  /** F-142-T04: its answer comes from a picture: in no digest, and no cloud model is told of it. */
  picture?: true;
}

/** The most earlier exchanges one conversation gives the planner. */
export const CONVERSATION_EXCHANGES = 40;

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
/** The newest exchanges that fit `chars` as the prompt writes them (`keep`) and the older ones that do not (`older`,
    oldest first): the caller summarises those, so they are not silently dropped. The newest always stays: "yes" needs
    its question. */
export function splitEarlier(context: Turn[], chars: number): { keep: Turn[]; older: Turn[] } {
  let used = 0;
  let at = context.length;
  while (at > 0) {
    const n = JSON.stringify(earlierItem(context[at - 1]!)).length + 1;
    if (at < context.length && used + n > chars) break;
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

/** What one call to the model reads of the exchanges: with the summary so far it fits the smallest window (4,096). */
const PIECE_CHARS = 6000;

export interface Rolled {
  text: string;
  /** One of the exchanges it was written from came from outside. */
  tainted: boolean;
}
/** The summary as the prompt writes it: marked when text from outside is in it. */
export type EarlierSummary = string | { text: string; tainted: true };
type AskLocal = (system: string, prompt: string) => Promise<string>;

/** The history for a route's window: what fits, and a local summary of what does not (none when `ask` is absent). */
export async function sizeHistory(
  context: Turn[] | undefined,
  windowTokens: number,
  replyTokens: number | undefined,
  ask?: AskLocal,
  kept = summaries,
): Promise<{ historyChars: number; keep: Turn[]; summary?: EarlierSummary }> {
  const room = historyChars(windowTokens, replyTokens);
  const { keep, older } = splitEarlier(context ?? [], room);
  const summary = older.length && ask ? await kept.summarize(older, ask) : undefined;
  return {
    historyChars: room,
    keep,
    ...(summary ? { summary: summary.tainted ? { text: summary.text, tainted: true } : summary.text } : {}),
  };
}

/** The rolling summary of a conversation's older exchanges, kept in this process by the newest exchange it covers: the
    next turn adds only what is new to the last one. Local-only: `ask` must run a local model. */
export class RollingSummaries {
  private readonly bySource = new Map<string, Rolled>();
  private static readonly MAX = 200;

  /** A call that fails is logged; what was summarised before it stays, and the next turn goes on from there. */
  async summarize(older: Turn[], ask: AskLocal): Promise<Rolled | undefined> {
    let at = older.length;
    let known: Rolled | undefined;
    while (at > 0 && !(known = this.bySource.get(older[at - 1]!.source ?? ''))) at--;
    try {
      while (at < older.length) {
        let end = at + 1;
        let used = line(older[at]!).length;
        while (end < older.length && (used += line(older[end]!).length + 2) <= PIECE_CHARS) end++;
        known = await this.extend(known, older.slice(at, end), ask);
        at = end;
      }
    } catch (e) {
      console.error(`The rolling summary failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return known;
  }

  private async extend(previous: Rolled | undefined, fresh: Turn[], ask: AskLocal): Promise<Rolled> {
    const prompt = `${previous ? `Summary so far:\n${previous.text}\n\n` : ''}New exchanges:\n${fresh.map(line).join('\n\n')}`;
    const text = (await ask(SYSTEM, prompt)).trim().slice(0, 1500);
    if (!text) throw new Error('the model wrote nothing');
    const rolled = { text, tainted: previous?.tainted === true || fresh.some((t) => t.tainted) };
    const source = fresh.at(-1)!.source;
    if (source) {
      if (this.bySource.size >= RollingSummaries.MAX) this.bySource.delete(this.bySource.keys().next().value!);
      this.bySource.set(source, rolled);
    }
    return rolled;
  }
}
const summaries = new RollingSummaries();
/** Kept apart: these never grew from an exchange that must stay on this computer (F-011-T20). */
export const cloudSummaries = new RollingSummaries();
/** Kept apart: these never grew from the words of another base (F-154-T08). */
export const ownSummaries = new RollingSummaries();
