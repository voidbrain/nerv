/**
 * B-585: which text in a request came from outside (a mail, a page, another program's answer), and how a card names it.
 * The ledger follows the sources (Ledger.outsideText); the owner reads the sentence on every card of such a request.
 */

/**
 * Tainted intakes that are the owner's own data, not text from outside: facts Lilith recalled (B-443), his reminders
 * and facts, here or on another base, and a print's data from FPVBuddy and Blueprints. `own:` marks a result judged by
 * what it holds that held no text from outside (src/store-sorties.ts).
 */
export const OWN_DATA = /^(memory:|own:|mcp:fleet\.print$|(tool|kaji:[^:]+):(reminders\.list|memory\.recall)$)/;

/** What stands where the nightly prune (src/retention.ts) took a text out. */
export const GONE = '…';

/** Any mark that reads as a double or an angle quote, straight or curly, and the single ones beside them. */
const QUOTES = /["\p{Pi}\p{Pf}\u201a\u201e\u2033\u2036\u275b-\u275e\u3003\u301d-\u301f\uff02]/gu;
/** Text as one line, `max` characters: no control, direction or line characters. */
export const flat = (text: string, max: number): string => {
  const clean = text.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};
/** The same on a card, also without quotes that could end its own. */
export const oneLine = (text: string, max = 80): string => flat(text.replace(QUOTES, "'"), max);

/**
 * What a change writes after outside text, without the characters no card can show: direction and zero-width marks, tag
 * and other hidden characters. A zero-width joiner inside an emoji stays, and so do line breaks and tabs.
 */
export function visible<T>(value: T): T {
  if (typeof value === 'string')
    return value
      .replace(/[\u2028\u2029]/g, ' ')
      .replace(
        /(?<!\p{Extended_Pictographic}\ufe0f?)\u200d|\u200d(?!\p{Extended_Pictographic})|(?![\t\n\r\u200d])\p{C}|[\u{e0100}-\u{e01ef}]/gu,
        '',
      ) as T;
  if (Array.isArray(value)) return value.map(visible) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [visible(k), visible(v)])) as T;
  return value;
}

/** The first `max` of what a card names, and how many it does not. */
export const firstOf = (names: readonly string[], max: number, separator: string): string =>
  [...names.slice(0, max), ...(names.length > max ? [`and ${names.length - max} more not shown`] : [])].join(separator);

export const outsideSentence = (sources: readonly string[], night = false): string =>
  `${night ? 'This comes from a conversation with text from outside' : 'Text from outside is in this conversation'}: ${firstOf(sources, 3, '; ')}.`;

/** B-585-T05: a recalled summary on a card: when it was written, and the mails, page or server its text came from. */
export const namedSummary = (until: string | undefined, sources: readonly string[]): string =>
  `${until ? `the summary written on ${until.slice(0, 10)}` : 'a summary that is no longer kept'}, which holds text from ${firstOf(sources, 2, ' and ')}`;

/** The mails, the page or the saved FPV notes in a tool's result, for a card; empty when it holds none. */
export function namedSources(value: unknown): string[] {
  const result = value as Record<string, unknown> | null | undefined;
  const page = (result?.after ?? result?.before) as { url?: unknown } | undefined;
  if (page?.url === GONE) return ['a page whose address is no longer kept'];
  if (typeof page?.url === 'string') return [`page "${oneLine(page.url.split(/[?#]/)[0]!)}"`];
  // Saved FPV notes cite a page or a manual: an answer that cites one holds text from there.
  if (Array.isArray(result?.citations))
    return result.citations.map((c) =>
      c === GONE ? 'saved FPV notes whose source is no longer kept' : `saved FPV notes "${oneLine(String(c))}"`,
    );
  const mails = (Array.isArray(result?.messages) ? result.messages : [result]) as (Record<string, unknown> | null)[];
  return mails.flatMap((m) => {
    if (m?.subject === GONE && m.from === GONE) return ['a mail whose words are no longer kept'];
    return typeof m?.subject === 'string' && typeof m.from === 'string'
      ? [`mail "${oneLine(m.subject)}" from "${oneLine(m.from)}"`]
      : [];
  });
}

/** The saved documents whose text a tool's result holds; undefined for a tool that returns none. */
export const DOCUMENTS_IN: Readonly<Record<string, (result: unknown) => (string | undefined)[]>> = {
  'docs.list': (result) => (result as { documents: { id: string }[] }).documents.map((d) => d.id),
  'docs.show': (result) => [(result as { id: string }).id],
  'docs.edit': (result) => [(result as { id: string }).id],
  'docs.compute': (result) => [(result as { citedDocument?: { id: string } | null }).citedDocument?.id],
  'pantry.check': (result) => [(result as { document?: { id: string } }).document?.id],
};
