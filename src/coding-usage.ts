import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

/**
 * F-166-T27: a coding job's token counts in the owner's private harness work-usage store (never in git, never sent;
 * design review in docs/design/F-166-T27.md). The harness tool stays the one writer: NERV runs tools/work-usage.mjs as
 * a child process (start, import, finish), so its privacy safeguards live in one place.
 */

/** One usage delta an agent reported (Claude's result, one Codex turn); input includes the cache counts. */
export interface AgentUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

/** The work-usage store the server reads and the coding jobs write: the override, NERV_WORK_USAGE_STORE, the default. */
export const workUsageStore = (override?: string): string =>
  override ?? process.env.NERV_WORK_USAGE_STORE ?? join(homedir(), '.local', 'state', 'project-harness', 'work-usage');

const TOOL = fileURLToPath(new URL('../tools/work-usage.mjs', import.meta.url));

const runTool = (args: string[]): Promise<Record<string, unknown>> =>
  new Promise((resolve, reject) =>
    execFile(
      process.execPath,
      [TOOL, ...args],
      { cwd: dirname(dirname(TOOL)), encoding: 'utf8', timeout: 20_000 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(stderr.trim() || err.message));
        try {
          resolve(JSON.parse(stdout) as Record<string, unknown>);
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      },
    ),
  );

/** Which store job each running coding job writes to, so a restart can finish what it left open. */
const SCHEMA = 'CREATE TABLE IF NOT EXISTS coding_usage_jobs(run_id TEXT PRIMARY KEY, usage_job TEXT NOT NULL)';

export class CodingUsageLedger {
  private readonly deps: { db: DatabaseSync; store: string; log: (message: string) => void };
  private readonly started = new Map<string, Promise<string | undefined>>();
  /** Resolves once the jobs a stopped service left open are finished as interrupted. */
  readonly recovered: Promise<void>;
  constructor(deps: { db: DatabaseSync; store: string; log: (message: string) => void }) {
    this.deps = deps;
    deps.db.exec(SCHEMA);
    const left = deps.db.prepare('SELECT run_id, usage_job FROM coding_usage_jobs').all() as {
      run_id: string;
      usage_job: string;
    }[];
    this.recovered = Promise.all(
      left.map(async (r) => {
        await this.call(['finish', `--job=${r.usage_job}`, '--coverage=unavailable', '--outcome=interrupted']);
        this.forget(r.run_id);
      }),
    ).then(() => undefined);
  }

  /** Never throws: a store failure is logged and the job goes on. */
  private async call(args: string[]): Promise<Record<string, unknown> | undefined> {
    try {
      return await runTool([...args, `--store=${this.deps.store}`]);
    } catch (e) {
      this.deps.log(`work-usage ${args[0]}: ${e instanceof Error ? e.message : String(e)}`);
      return undefined;
    }
  }

  private forget(runId: string): void {
    this.deps.db.prepare('DELETE FROM coding_usage_jobs WHERE run_id = ?').run(runId);
  }

  /** Opens the store job of a coding run (activity coding); resolves with its id, undefined when the store refused. */
  start(runId: string, job: { repository: string; agent: string; stepId?: string; model?: string }): Promise<unknown> {
    const item = /^[BF]-\d{3}/.exec(job.stepId ?? '')?.[0];
    const opened = this.call([
      'start',
      `--repository=${job.repository}`,
      `--item=${item ?? 'unallocated'}`,
      ...(item && job.stepId !== item ? [`--task=${job.stepId}`] : []),
      `--agent=${job.agent}`,
      ...(job.model ? [`--model=${job.model}`] : []),
      '--activity=coding',
    ]).then((out) => {
      if (typeof out?.job !== 'string') return undefined;
      this.deps.db.prepare('INSERT INTO coding_usage_jobs(run_id, usage_job) VALUES(?, ?)').run(runId, out.job);
      return out.job;
    });
    this.started.set(runId, opened);
    return opened;
  }

  /**
   * Imports each usage delta (source nerv-coding-job, eventId <run id>:<n>) and finishes the store job. No usage is
   * coverage unavailable and no event: unknown, never zero. Never throws.
   */
  async finish(
    runId: string,
    outcome: 'done' | 'failed' | 'interrupted',
    usage: readonly AgentUsage[] | undefined,
    meta: { provider: string | null; model: string | null },
  ): Promise<void> {
    const job = await this.started.get(runId);
    this.started.delete(runId);
    if (!job) return;
    let imported = 0;
    if (usage?.length) {
      const dir = mkdtempSync(join(tmpdir(), 'nerv-usage-'));
      try {
        for (const [i, u] of usage.entries()) {
          const file = join(dir, `${i + 1}.json`);
          const delta = { version: 1, kind: 'delta', source: 'nerv-coding-job', eventId: `${runId}:${i + 1}` };
          writeFileSync(file, JSON.stringify({ ...delta, activity: 'coding', ...meta, ...u }), {
            mode: 0o600,
            flag: 'wx',
          });
          if (await this.call(['import', `--job=${job}`, `--file=${file}`])) imported++;
        }
      } catch (e) {
        this.deps.log(`work-usage import: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
    const coverage = !imported ? 'unavailable' : imported === usage!.length ? 'complete' : 'partial';
    await this.call(['finish', `--job=${job}`, `--coverage=${coverage}`, `--outcome=${outcome}`]);
    this.forget(runId);
  }
}
