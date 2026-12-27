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
