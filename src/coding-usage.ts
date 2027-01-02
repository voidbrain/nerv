/**
 * F-166-T27: a coding job NERV runs records its token counts in the private work-usage store (the harness ledger,
 * project-harness:F-048) so Tokens per session has numbers for it. The store has one writer, the harness tool
 * `tools/work-usage.mjs` (`main`: start, import, finish), which keeps its safeguards in one place: folders 0700, files
 * 0600, never inside a checkout, no links, ids, agent, model, activity, times and counts only. This module only calls it.
 *
 * Design review 2026-12-19 (docs/design/F-166-T27.md): a validated delta per agent report (`<runId>:<n>`, a Codex turn
 * `<runId>:turn:<n>`), never a result total of a session; an agent that reports nothing records no event and coverage
 * unavailable, never a zero; the import file lives in a private temporary folder and is removed; every failure is
 * caught, logged in one line without contents, and never changes the job's result.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** One report of an agent's usage, as the ledger's delta counts it (cache counts are subsets of the input). */
export interface AgentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

/** F-166-T27: a reported count as the ledger takes it: a whole number, or null when the agent did not report one. */
export const count = (v: unknown): number | null =>
  Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : null;
/** Claude's input as the ledger counts it: the cache reads and writes are part of it; unknown when one is missing. */
const tokensIn = (u: Record<string, unknown>): number | null => {
  const parts = [count(u.input_tokens), count(u.cache_read_input_tokens), count(u.cache_creation_input_tokens)];
  return parts.every((p) => p !== null) ? (parts as number[]).reduce((a, b) => a + b, 0) : null;
};
export const claudeDelta = (u: Record<string, unknown>): AgentUsage => ({
  inputTokens: count(u.input_tokens) === null ? null : tokensIn(u),
  outputTokens: count(u.output_tokens),
  cacheReadTokens: count(u.cache_read_input_tokens),
  cacheWriteTokens: count(u.cache_creation_input_tokens),
  reasoningTokens: null,
});

/**
 * B-561: a Claude result's `usage` leaves its helpers' tokens out; `modelUsage`, one entry per model, has them. The sum
 * of those entries, in `usage`'s names; a count one entry lacks is left out (unknown). Without them, or with an entry that
 * has no count at all, `usage` itself.
 */
export function claudeUsage(result: Record<string, unknown>): Record<string, unknown> {
  const names = {
    input_tokens: 'inputTokens',
    output_tokens: 'outputTokens',
    cache_read_input_tokens: 'cacheReadInputTokens',
    cache_creation_input_tokens: 'cacheCreationInputTokens',
  };
  const models = Object.values((result.modelUsage ?? {}) as Record<string, Record<string, unknown> | null>).map(
    (m) => m ?? {},
  );
  if (!models.length || models.some((m) => Object.values(names).every((name) => count(m[name]) === null)))
    return (result.usage ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(names)
      .filter(([, name]) => models.every((m) => count(m[name]) !== null))
      .map(([key, name]) => [key, models.reduce((sum, m) => sum + (m[name] as number), 0)]),
  );
}

export type UsageOutcome = 'done' | 'failed' | 'interrupted';

export interface UsageMeta {
  runId: string;
  repository: string;
  /** The backlog step (`F-166-T27`) or record (`F-166`); none files the job under `unallocated`. */
  stepId?: string | undefined;
  agent: 'claude' | 'codex';
  model?: string | undefined;
  /** Build jobs record `coding`, review jobs `review` (the phase names of the ledger). */
  activity: 'coding' | 'review';
}

/** A started ledger job. `finished` makes the end happen once, whatever path reaches it. */
export interface UsageJob {
  store: string;
  id: string;
  meta: UsageMeta;
  finished: boolean;
}

type Tool = { main: (args: string[], cwd: string) => Record<string, unknown> };
// A computed specifier: the tool is plain JavaScript beside the sources (and copied into the install folder).
const loadTool = (): Promise<Tool> => import(new URL('../tools/work-usage.mjs', import.meta.url).href) as Promise<Tool>;

let codexJobEnded: (() => void) | undefined;
/** B-439-T10: what follows the end of each Codex job the store recorded, however it ended; undefined takes it back. */
export const whenCodexJobEnds = (then: (() => void) | undefined): void => {
  codexJobEnded = then;
};

const SOURCE = 'nerv-coding-job';
const note = (runId: string, e: unknown) =>
  console.error(
    `Coding job ${runId}: its token counts were not recorded (${(e instanceof Error ? e.message : 'error').slice(0, 120)}).`,
  );

/** Starts the job in the store; undefined when the store cannot take it (the job runs on, unrecorded). */
export async function beginUsage(store: string, meta: UsageMeta): Promise<UsageJob | undefined> {
  try {
    const tool = await loadTool();
    const item = /^[BF]-\d{3}/.exec(meta.stepId ?? '')?.[0] ?? 'unallocated';
    const args = [
      'start',
      `--store=${store}`,
      `--repository=${meta.repository}`,
      `--item=${item}`,
      ...(meta.stepId && item !== 'unallocated' && meta.stepId !== item ? [`--task=${meta.stepId}`] : []),
      `--agent=${meta.agent}`,
      ...(meta.model ? [`--model=${meta.model}`] : []),
      `--activity=${meta.activity}`,
    ];
    const started = tool.main(args, process.cwd());
    return { store, id: String(started.job), meta, finished: false };
  } catch (e) {
    note(meta.runId, e);
    return undefined;
  }
}

/**
 * Imports what the agent reported and closes the job, once. No report: no event and `unavailable`. A job that did not
 * end `done`, or a report the ledger refused, is `partial`: the counts it holds are real, the rest is unknown.
 */
export async function finishUsage(
  job: UsageJob | undefined,
  usage: readonly AgentUsage[] | undefined,
  outcome: UsageOutcome,
): Promise<void> {
  if (!job || job.finished) return;
  job.finished = true;
  const { runId, agent, activity, model } = job.meta;
  let folder: string | undefined;
  try {
    const tool = await loadTool();
    const deltas = usage ?? [];
    let refused = false;
    if (deltas.length) folder = mkdtempSync(join(tmpdir(), 'nerv-usage-'));
    for (const [n, d] of deltas.entries()) {
      try {
        const file = join(folder!, `${n}.json`);
        writeFileSync(
          file,
          JSON.stringify({
            version: 1,
            kind: 'delta',
            source: SOURCE,
            eventId: agent === 'codex' ? `${runId}:turn:${n}` : `${runId}:${n}`,
            activity,
            provider: agent,
            model: model ?? null,
            ...d,
          }),
          { flag: 'wx', mode: 0o600 },
        );
        tool.main(['import', `--store=${job.store}`, `--job=${job.id}`, `--file=${file}`], process.cwd());
      } catch (e) {
        refused = true;
        note(runId, e);
      }
    }
    const coverage = !deltas.length ? 'unavailable' : outcome === 'done' && !refused ? 'complete' : 'partial';
    tool.main(
      ['finish', `--store=${job.store}`, `--job=${job.id}`, `--coverage=${coverage}`, `--outcome=${outcome}`],
      process.cwd(),
    );
  } catch (e) {
    note(runId, e);
  } finally {
    if (folder) rmSync(folder, { recursive: true, force: true });
    if (agent === 'codex') codexJobEnded?.();
  }
}
