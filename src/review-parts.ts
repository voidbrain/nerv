/**
 * F-192-T20: a large review is read in parts. A change of many files is split by directory before it starts, each part
 * read with its own share of tokens; a part that passes its share is split in halves and goes on, what the other parts
 * found is kept, and a file no reading could take is named, never taken as read. When the parts found nothing to mend,
 * one last short look reads how they meet. Plain TypeScript.
 */
import type { AgentUsage } from './coding-usage.ts';
import { REVIEW_PART_FILES, type ReviewFinding, type ReviewVerdict } from './pr-reviews.ts';
import { NoVerdict, type ReviewTask } from './review-run.ts';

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
  files: readonly string[],
  parts: string[][] | null,
  o: { signal: AbortSignal; limitMs: number; onUse?: (tokens: number) => void },
): Promise<ReviewVerdict & { usage: readonly AgentUsage[] }> {
  const queue: (string[] | null)[] = parts ?? [null];
  const found: ReviewFinding[] = [];
  const usage: AgentUsage[] = [];
  const unread: string[] = [];
  let tokens = 0;
  let changes = false;
  let split = parts !== null;
  const fail = (e: NoVerdict, last = e.last) => {
    const out = new NoVerdict(e.message, tokens, usage, last);
    out.found = found;
    return out;
  };
  /** One reading: true when it gave a verdict, else why it had none. */
  const attempt = async (t: ReviewTask, tokensOf: number) => {
    try {
      const before = tokens;
      const onUse = (n: number) => o.onUse?.(before + n);
      const v = await read(path, t, { ...o, tokens: tokensOf, onUse });
      tokens += v.tokens;
      usage.push(...v.usage);
      found.push(...v.findings);
      changes ||= v.verdict === 'CHANGES';
      return true;
    } catch (e) {
      if (!(e instanceof NoVerdict)) throw e;
      if (!e.over && !split && !found.length) throw e; // nothing came before it: as it was
      usage.push(...e.usage);
      tokens += e.tokens ?? share;
      if (!e.over) throw fail(e);
      return e;
    }
  };
  while (queue.length) {
    const only = queue.shift()!;
    if (o.signal.aborted) throw fail(new NoVerdict('NERV stopped it', 0));
    const said = await attempt(only ? { ...task, only } : task, share);
    if (said === true) continue;
    const left = only ?? files;
    if (left.length > 1) {
      const half = Math.ceil(left.length / 2);
      queue.unshift([...left.slice(0, half)], [...left.slice(half)]);
      split = true;
    } else if (left.length === 1) unread.push(left[0]!);
    else throw fail(said);
  }
  if (unread.length) throw fail(new NoVerdict(`not read: ${unread.join(', ')}`), true);
  if (split && !changes) {
    const said = await attempt({ ...task, joins: true }, Math.floor(share / 5));
    if (said !== true) throw fail(said);
  }
  const blocking = changes || found.some((f) => f.blocking);
  return { verdict: blocking ? 'CHANGES' : 'APPROVE', findings: found, tokens, usage };
}
