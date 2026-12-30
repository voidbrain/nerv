/**
 * F-011-T20: Misato's own lists of requests and approvals name what was asked. The entries of a request sent as Local, or
 * about a picture, or asked or answered by another base, are marked where the list is made; a cloud model then reads the entry without words.
 * No imports: the dashboard's build reads this too.
 */
export type Kept = 'local' | 'peer' | 'picture';
type Entry = Record<string, unknown> & { kept?: Kept };

const LISTS = ['sorties.explain', 'approvals.list'];
export const NOT_SHOWN = 'not shown here';
/** What an entry keeps for a cloud model: which one it is, how it stands and when. */
const PLAIN = [
  'id',
  'sortieId',
  'shortId',
  'found',
  'status',
  'created',
  'closed',
  'expires',
  'tool',
  'effect',
  'pattern',
];

const each = (result: unknown, change: (entry: Entry) => Entry): unknown => {
  if (Array.isArray(result)) return result.map((e) => change(e as Entry));
  if (!result || typeof result !== 'object') return result;
  const out = { ...(result as Entry) };
  const inside = ['approvals', 'questions', 'candidates'].filter((k) => Array.isArray(out[k]));
  for (const k of inside) out[k] = (out[k] as Entry[]).map(change);
  return inside.length ? out : change(out);
};

/** The result of one of the lists, its entries marked; `keptOf` takes the start of a request's id. */
export function markKept(tool: string, result: unknown, keptOf: (id: string) => Kept | undefined): unknown {
  if (!LISTS.includes(tool)) return result;
  return each(result, (entry) => {
    const id =
      entry.sortieId ?? entry.id ?? (typeof entry.shortId === 'string' ? entry.shortId.slice(2, 10) : undefined);
    const kept = typeof id === 'string' && id ? keptOf(id.toLowerCase()) : undefined;
    return kept ? { ...entry, kept } : entry;
  });
}

/** Whether a step shows an entry about a picture. */
export const showsPicture = (step: { result?: unknown }): boolean =>
  !!JSON.stringify(step.result)?.includes('"kept":"picture"');

/** A step as a cloud model reads it. */
export function withoutKept<S extends { tool?: string; result?: unknown }>(step: S): S {
  if (!step.tool || !LISTS.includes(step.tool)) return step;
  let hidden = false;
  const result = each(step.result, (entry) => {
    if (!entry.kept) return entry;
    hidden = true;
    return { ...Object.fromEntries(PLAIN.filter((k) => k in entry).map((k) => [k, entry[k]])), text: NOT_SHOWN };
  });
  if (!hidden) return step;
  // A line that sums up several entries has their words too.
  if (result && typeof result === 'object' && 'summary' in result)
    return { ...step, result: { ...result, summary: NOT_SHOWN } };
  return { ...step, result };
}
