/**
 * B-441-T13: a PR's failed CI run is re-run once by NERV itself, with no card (owner 2026-12-19), when every test that
 * failed in it is a known flake: one test, listed with its record in docs/work/known-flakes.json. Review of #2242: the
 * failing test decides, read from the job's log, never the check's name alone; the jobs that only report other jobs'
 * results fail with a flaky shard and are left out. Anything unlisted or unreadable re-runs nothing.
 * Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import { gitCommandEnv } from './coding-job.ts';
import { failedRunsFor, writeRefusal, type PrTarget } from './github-actions.ts';
import { parsePrState, PR_VIEW_FIELDS } from './pr-state.ts';
import { countGh } from './github-spend.ts';

/** One test that fails now and then, the check it fails in and the record that tracks it. */
export interface KnownFlake {
  record: string;
  check: string;
  test: string;
}

export interface KnownFlakes {
  /** The repository whose tests these are. */
  repo: string;
  /** The jobs that only report other jobs' results, each with the one step that does it. */
  aggregates: Record<string, string>;
  flakes: KnownFlake[];
}

/** The list the records keep; a missing or malformed file lists none (nothing is then re-run). */
export function readKnownFlakes(file: string): KnownFlakes {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as {
      repo: string;
      aggregates: Record<string, string>;
      flakes: { record: string; checks: string[]; test: string }[];
    };
    return {
      repo: v.repo,
      aggregates: v.aggregates,
      flakes: v.flakes.flatMap(({ record, checks, test }) => checks.map((check) => ({ record, check, test }))),
    };
  } catch {
    return { repo: '', aggregates: {}, flakes: [] };
  }
}

/**
 * The names of the tests that failed in a job's log: the quiet reporter's `✖ name (file:line)` lines and TAP's
 * `not ok N - name`, without a suite that failed only because a test in it did. None when they are not as many as the
 * log's own totals count: a cut log (tools/evaluate.mjs prints the last 24,000 characters) can hide a real failure.
 */
export function failedTests(log: string): string[] {
  const lines = log.split(/\r?\n/).map((l) => l.replace(/^\S+Z /, ''));
  const names: string[] = [];
  let counted = 0;
  lines.forEach((line, i) => {
    const totals = /^✖ tests \d+, |^# (?:fail|cancelled) \d+$/.test(line) ? line : '';
    for (const m of totals.matchAll(/\b(?:fail|cancelled) (\d+)/g)) counted += Number(m[1]);
    const quiet = /^✖ (?!tests \d+, )(.+?)(?: \([^()]*:\d+\))?$/.exec(line);
    if (quiet) names.push(quiet[1]!);
    const tap = /^\s*not ok \d+ - (.+)$/.exec(line);
    if (!tap) return;
    const end = lines.findIndex((l, j) => j > i && /^\s*\.\.\.$/.test(l));
    if (!lines.slice(i + 1, end < 0 ? i + 1 : end).some((l) => /^\s*failureType: 'subtestsFailed'$/.test(l)))
      names.push(tap[1]!.replace(/\\([#\\])/g, '$1'));
  });
  return names.length === counted ? names : [];
}

interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
}

const execute = promisify(execFile);
/** gh off the service's event loop, without GH_REPO or GH_HOST, so every call goes to the explicit voidbrain path. */
export async function ghAsync(args: string[], who = 'flaky rerun'): Promise<string> {
  countGh(who, args);
  const env = gitCommandEnv();
  delete env.GH_REPO;
  delete env.GH_HOST;
  return (await execute('gh', args, { encoding: 'utf8', env, timeout: 30_000, maxBuffer: 64 * 1024 * 1024 })).stdout;
}

export class FlakeRerunner {
  /** The runs already decided: re-run (even when GitHub refused or its answer was lost), or failed on something else. */
  private readonly decided = new Set<number>();
  private readonly known: KnownFlakes;
  private readonly gh: (args: string[]) => Promise<string>;
  constructor(known: KnownFlakes, gh: (args: string[]) => Promise<string> = ghAsync) {
    this.known = known;
    this.gh = gh;
  }

  /** Re-runs the failed jobs of the PR's failed runs once, and says the flake's record; null when it does not. */
  async rerun(target: PrTarget): Promise<string | null> {
    if (target.repo !== this.known.repo) return null;
    const repo = `repos/voidbrain/${target.repo}`;
    const view = ['pr', 'view', String(target.pr), '--repo', `voidbrain/${target.repo}`, '--json', PR_VIEW_FIELDS];
    const state = parsePrState(target.repo, target.pr, JSON.parse(await this.gh(view)));
    if (writeRefusal(state, target.head, 'main')) return null;
    const { workflow_runs: runs } = JSON.parse(
      await this.gh(['api', `${repo}/actions/runs?head_sha=${target.head}&per_page=100`]),
    ) as { workflow_runs: unknown[] };
    const ids = failedRunsFor(runs, target, state.headBranch, true);
    // a failed run past its first attempt was re-run once already: this head never gets a second one
    if (!ids.length || ids.length !== failedRunsFor(runs, target, state.headBranch).length) return null;
    const records: string[] = [];
    for (const id of ids) {
      if (this.decided.has(id)) return null;
      const record = await this.flakeOf(repo, id);
      if (!record) {
        this.decided.add(id);
        return null;
      }
      records.push(record);
    }
    if (ids.some((id) => this.decided.has(id))) return null; // another pass took it while this one read the logs
    for (const id of ids) this.decided.add(id);
    let started = false;
    for (const id of ids)
      try {
        await this.gh(['api', '-X', 'POST', `${repo}/actions/runs/${id}/rerun-failed-jobs`]);
        started = true;
      } catch (e) {
        if (!started && id === ids.at(-1)) throw e;
      }
    return records[0]!;
  }

  /** The record of the flake a run failed on, or null when anything else failed in it. */
  private async flakeOf(repo: string, run: number): Promise<string | null> {
    const listed = JSON.parse(await this.gh(['api', `${repo}/actions/runs/${run}/jobs?per_page=100`])) as {
      total_count: number;
      jobs: Job[];
    };
    if (listed.total_count !== listed.jobs.length) return null;
    let record: string | null = null;
    for (const job of listed.jobs) {
      if (['success', 'skipped', 'neutral'].includes(String(job.conclusion))) continue;
      const steps = (job.steps ?? []).filter((s) => s.conclusion === 'failure').map((s) => s.name);
      const reports = this.known.aggregates[job.name];
      if (reports !== undefined && steps.length === 1 && steps[0] === reports) continue;
      const flakes = this.known.flakes.filter((f) => f.check === job.name);
      if (!flakes.length) return null;
      // gh refuses to print a log that holds colour codes without this flag
      const log = await this.gh(['api', '--allow-escape-sequences', `${repo}/actions/jobs/${job.id}/logs`]);
      const tests = failedTests(log);
      const found = tests.map((t) => flakes.find((f) => f.test === t)?.record);
      if (!found.length || !found.every(Boolean)) return null;
      record ??= found[0]!;
    }
    return record;
  }
}
