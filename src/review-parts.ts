/**
 * F-192-T20: a large review is read in parts. A change of many files is split by directory before it starts, each part
 * read with its own share of tokens; a part that passes its share is split in halves and goes on, what the other parts
 * found is kept, and a file no reading could take is named, never taken as read. A finding that must be mended makes the
 * review a no, whatever happens to the parts after it. One last short look reads how the parts meet. Plain TypeScript.
 */
import type { AgentUsage } from './coding-usage.ts';
import { REVIEW_PART_FILES, type ReviewFinding, type ReviewVerdict } from './pr-reviews.ts';
import { NOTHING_CHANGED, NoVerdict, type ReviewTask } from './review-run.ts';
import { later } from './watch-rounds.ts';

type Read = (
  repoPath: string,
  task: ReviewTask,
  o: { signal: AbortSignal; limitMs: number; tokens: number; onUse?: (tokens: number) => void },
) => Promise<ReviewVerdict & { usage: readonly AgentUsage[] }>;

/** The files of a large change in parts that belong together, by directory, none of more than `REVIEW_PART_FILES`; null: one reading. */
export function partsOf(files: readonly string[]): string[][] | null {
  if (files.length <= REVIEW_PART_FILES) return null;
  const byDir = new Map<string, string[]>();
  for (const f of files) {
    const dir = f.split('/').slice(0, -1).join('/');
    byDir.set(dir, [...(byDir.get(dir) ?? []), f]);
  }
  const parts: string[][] = [];
  let part: string[] = [];
  for (const group of byDir.values()) {
    for (let i = 0; i < group.length; i += REVIEW_PART_FILES) {
      const chunk = group.slice(i, i + REVIEW_PART_FILES);
      if (part.length + chunk.length > REVIEW_PART_FILES) {
        parts.push(part);
        part = [];
      }
      part.push(...chunk);
    }
  }
  if (part.length) parts.push(part);
  return parts;
}

/** Reads the change whole, or in `parts`; `share`: the tokens of one reading. Throws `NoVerdict`, with what the parts found. */
export async function readInParts(
  read: Read,
  share: number,
  path: string,
  task: ReviewTask,
  /** One that moved is both its names, read together. */
  files: readonly (string | readonly string[])[],
  parts: string[][] | null,
  o: {
    signal: AbortSignal;
    limitMs: number;
    /** After its limit a reader has this long to stop; then it is given up. */
    graceMs?: number;
    /** The tokens of all readings together: the most of one review, and what its earlier tries used of it. */
    total?: { most: number; used: number };
    onUse?: (tokens: number) => void;
    /** A reading begins: the review is at work. */
    onRead?: () => void;
    /** What an earlier try of this commit found that must be mended: no later try drops it. */
    before?: readonly ReviewFinding[];
    /** A part found something: all that was found so far, to keep at once. */
    onFound?: (found: readonly ReviewFinding[]) => void;
  },
): Promise<ReviewVerdict & { usage: readonly AgentUsage[] }> {
  const queue: (typeof files | null)[] = parts ?? [null];
  const found: ReviewFinding[] = (o.before ?? []).filter((f) => f.blocking);
  const usage: AgentUsage[] = [];
  const unread: string[] = [];
  let tokens = 0;
  let changes = false;
  let split = parts !== null;
  const blocks = () => changes || found.some((f) => f.blocking);
  /** The end with a part unread: a no once something must be mended, since another try could lose it; else no verdict. */
  const ends = (e: NoVerdict, last = e.last): ReviewVerdict & { usage: readonly AgentUsage[] } => {
    if (blocks()) {
      // This goes on GitHub: fixed words, and files of the change at most. The reason itself stays in NERV (`broken`).
      const part = unread.length
        ? `these files could not be read: ${unread.join(', ')}`
        : 'a part of it could not be read';
      const what = `The change was not read whole: ${part}. What is named here was found in the parts that were.`;
      found.push({ where: 'the review', what, blocking: false, security: false });
      return { verdict: 'CHANGES', findings: found, tokens, usage, broken: e.message };
    }
    const out = new NoVerdict(e.message, tokens, usage, last);
    out.found = found;
    throw out;
  };
  /** One reader within its limit; one that ignores it is stopped and given up, so none holds a place for ever. */
  const within = async (t: ReviewTask, tokensOf: number, onUse: (n: number) => void) => {
    const own = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_, giveUp) => {
      timer = later(
        'The limit of a reader',
        () => {
          own.abort();
          giveUp(new NoVerdict('the reader did not end at its limit', null));
        },
        o.limitMs + (o.graceMs ?? 60_000),
      );
      timer.unref();
    });
    const signal = AbortSignal.any([o.signal, own.signal]);
    try {
      o.onRead?.();
      return await Promise.race([read(path, t, { signal, limitMs: o.limitMs, tokens: tokensOf, onUse }), limit]);
    } finally {
      clearTimeout(timer);
    }
  };
  const left = () => (o.total ? o.total.most - o.total.used - tokens : Infinity);
  /** One reading: true when it gave a verdict, else why it had none. */
  const attempt = async (t: ReviewTask) => {
    const tokensOf = Math.min(share, left());
    if (tokensOf <= 0) {
      const most = (o.total!.most / 1e6).toFixed(1);
      return new NoVerdict(`it needs more than the ${most} million tokens of one review in all`, 0, [], true);
    }
    try {
      const before = tokens;
      const onUse = (n: number) => o.onUse?.(before + n);
      const v = await within(t, tokensOf, onUse);
      tokens += v.tokens;
      usage.push(...v.usage);
      changes ||= v.verdict === 'CHANGES';
      // A no whose findings are all small still is one, for a later try too.
      const no = v.verdict === 'CHANGES' && !v.findings.some((f) => f.blocking);
      const news = no ? v.findings.map((f) => ({ ...f, blocking: true })) : v.findings;
      for (const f of news) {
        const known = found.find((k) => k.where === f.where && k.what === f.what);
        if (!known) found.push({ ...f });
        else {
          known.blocking ||= f.blocking;
          known.security ||= f.security;
        }
      }
      if (found.length) o.onFound?.(found);
      return true;
    } catch (e) {
      // A second reading with no difference at all is planned again whole, whatever an earlier try of it found.
      if (t.since && !t.only && e instanceof NoVerdict && e.message === NOTHING_CHANGED) throw e;
      if (!split && !found.length && !(e instanceof NoVerdict && e.over)) throw e; // nothing came before it
      // Another error came before this part's reader began: it used nothing, and what was read before it stays.
      if (!(e instanceof NoVerdict)) return new NoVerdict(short(e), 0);
      usage.push(...e.usage);
      tokens += e.tokens ?? tokensOf;
      return e;
    }
  };
  while (queue.length) {
    const only = queue.shift()!;
    if (o.signal.aborted) return ends(new NoVerdict('NERV stopped it', 0));
    const said = await attempt(only ? { ...task, only: only.flat() } : task);
    if (said === true) continue;
    if (!said.over) return ends(said);
    const rest = only ?? files;
    if (rest.length > 1) {
      const half = Math.ceil(rest.length / 2);
      queue.unshift(rest.slice(0, half), rest.slice(half));
      split = true;
    } else if (rest.length === 1) unread.push(...rest.flat());
    else return ends(said);
  }
  if (unread.length) return ends(new NoVerdict(`not read: ${unread.join(', ')}`), true);
  if (split) {
    const said = await attempt({ ...task, joins: true });
    if (said !== true) return ends(said);
  }
  return { verdict: blocks() ? 'CHANGES' : 'APPROVE', findings: found, tokens, usage };
}

/** The first line of what went wrong; gh's own words may hold a path, so only its kind is kept. */
export function short(e: unknown): string {
  const words = e instanceof Error ? e.message : String(e);
  return /^Command failed/.test(words) ? 'a command did not answer' : words.split('\n')[0]!.slice(0, 200);
}
