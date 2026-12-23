/**
 * B-585: which text in a request came from outside (a mail, a page, another program's answer), and how a card names it.
 * The ledger follows the sources (Ledger.outsideText); the owner reads the sentence on every card of such a request.
 */

/**
 * Tainted intakes that are the owner's own data, not text from outside: memories Lilith recalled (B-443), his reminders
 * and facts, here or on another base, and a print's data from FPVBuddy and Blueprints. `own:` marks a result judged by
 * what it holds that held no text from outside (src/store-sorties.ts).
 */
export const OWN_DATA = /^(memory:|own:|mcp:fleet\.print$|(tool|kaji:[^:]+):(reminders\.list|memory\.recall)$)/;

/** Text on a card as one short line: no control, direction or line characters, no quotes that could end its own. */
export const oneLine = (text: string, max = 80): string => {
  const clean = text
    .replace(/[\p{C}\p{Z}]+/gu, ' ')
    .replaceAll('"', "'")
    .trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/** The first `max` of what a card names, and how many it does not. */
export const firstOf = (names: readonly string[], max: number, separator: string): string =>
  [...names.slice(0, max), ...(names.length > max ? [`and ${names.length - max} more not shown`] : [])].join(separator);

export const outsideSentence = (sources: readonly string[]): string =>
  `Text from outside is in this conversation: ${firstOf(sources, 3, '; ')}.`;

/** The mails or the page in a tool's result, for a card; empty when it holds neither. */
export function namedSources(value: unknown): string[] {
  const result = value as Record<string, unknown> | null | undefined;
  const page = (result?.after ?? result?.before) as { url?: unknown } | undefined;
  if (typeof page?.url === 'string') return [`page "${oneLine(page.url.split(/[?#]/)[0]!)}"`];
  const mails = (Array.isArray(result?.messages) ? result.messages : [result]) as (Record<string, unknown> | null)[];
  return mails.flatMap((m) =>
    typeof m?.subject === 'string' && typeof m.from === 'string'
      ? [`mail "${oneLine(m.subject)}" from "${oneLine(m.from)}"`]
      : [],
  );
}

/** The saved documents whose text a tool's result holds; undefined for a tool that returns none. */
export const DOCUMENTS_IN: Readonly<Record<string, (result: unknown) => (string | undefined)[]>> = {
  'docs.list': (result) => (result as { documents: { id: string }[] }).documents.map((d) => d.id),
  'docs.show': (result) => [(result as { id: string }).id],
  'docs.edit': (result) => [(result as { id: string }).id],
  'docs.compute': (result) => [(result as { citedDocument?: { id: string } | null }).citedDocument?.id],
  'pantry.check': (result) => [(result as { document?: { id: string } }).document?.id],
};
