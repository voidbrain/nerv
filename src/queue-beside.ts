/**
 * F-239-T02: why a queue's step does not start beside the coding jobs of its repository, as far as the supervisor knows
 * it: the running jobs' records and areas, and what the last start was told (src/job-rules.ts). Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Switches } from './config-switches.ts';
import { dependabotTook, REPAIR_STEP, repairWait } from './at-work.ts';
import { repoJobs, type receiptJob } from './job-neighbours.ts';
import { jobWait, type JobWait } from './job-rules.ts';
import type { WorkGraphNode } from './live-index.ts';
import { placesForJobs } from './places.ts';
import { REPAIR_HELD, repairsOff } from './repair-day.ts';

/** A coding job beside which a step would start. */
export interface RunningBeside extends ReturnType<typeof receiptJob> {
  id: string;
  areas: readonly string[];
}
const jobsOf = (running: readonly RunningBeside[]) => running.map((r) => r.id).join();
/** How long a file that a step shares with a running job holds it without asking again. */
const HELD_FILES_MS = 5 * 60_000;
/** What a start is told once the files of both steps are read: the queue takes its next step. */
const HELD: ReadonlySet<string> = new Set(['file-overlap', 'same-record', 'same-area']);

export class BesideJobs {
  private readonly deps: {
    db: DatabaseSync;
    repos(): readonly string[];
    jobsPerRepo(): number;
    limits?(): Switches;
  };
  constructor(deps: BesideJobs['deps']) {
    this.deps = deps;
  }

  /** The coding jobs that hold a place in each repository (running or uncertain, the owner's own included). */
  running(nodes: readonly WorkGraphNode[]): Map<string, RunningBeside[]> {
    const areas = new Map(nodes.map((n) => [n.id, n.areas ?? []]));
    return new Map(
      this.deps
        .repos()
        .map((repo) => [
          repo,
          repoJobs(this.deps.db, repo).map((j) => ({ ...j, areas: areas.get(`${repo}:${j.step}`) ?? [] })),
        ]),
    );
  }

  /** Whether a job runs on this very step (repo:STEP-ID), or on none it names. */
  isOn(repo: string, step: string): boolean {
    return repoJobs(this.deps.db, repo).some((j) => !j.step || `${repo}:${j.step}` === step);
  }

  /**
   * What a start was told, by step, or by repository when it goes for each of its steps (files not read, an answer the
   * owner owes): asked again in the next pass, a shared file only once the jobs there changed or after HELD_FILES_MS.
   */
  private readonly told = new Map<string, { wait: JobWait; jobs: string; pass: Date }>();

  /** A running repair that the owner no longer wants (the repairs are off, or its queue is paused), or that Dependabot has by now. */
  unwanted(step: string, paused: boolean): boolean {
    const { db, limits } = this.deps;
    return REPAIR_STEP.test(step) && (paused || repairsOff(db, limits?.() ?? {}) || dependabotTook(db, step) !== null);
  }

  /** B-651-T03: why the queue lets the repair `step` go, once Dependabot has it: the card for its package goes too. */
  async taken(
    step: string,
    ended: object | null,
    cancelCard?: (id: string) => Promise<unknown>,
  ): Promise<string | null> {
    const took = dependabotTook(this.deps.db, step);
    if (took && ended && 'approval' in ended && typeof ended.approval === 'string')
      await cancelCard?.(ended.approval).catch(() => console.error(`The package card of ${step} was not declined.`));
    return took && `${REPAIR_HELD} ${took}`;
  }

  /** Keeps what a start of `step` was told in this pass; whether the queue's next step may start instead. */
  tell(step: string, repo: string, wait: JobWait, running: readonly RunningBeside[], pass: Date): boolean {
    const all = 'unread' in wait || 'many' in wait || wait.cause === 'git-settings';
    this.told.set(all ? repo : step, { wait, jobs: jobsOf(running), pass });
    return all || HELD.has(wait.cause);
  }

  /** Why a step does not start beside the jobs of its repository. */
  held(n: WorkGraphNode, running: readonly RunningBeside[], now: Date): JobWait | null {
    const asks = this.told.get(n.repo);
    if (asks?.wait.cause === 'git-settings' && asks.pass === now) return asks.wait;
    const repair = repairWait(this.deps.db, n.repo, n.stepId, this.deps.limits?.() ?? {});
    if (repair) return repair;
    const wait = jobWait(n.repo, { job: '', step: n.stepId, areas: n.areas ?? [] }, running, {
      limit: this.deps.jobsPerRepo(),
      addOnlyFiles: [],
      all: placesForJobs(this.deps.db),
      later: true,
    });
    if (wait || !running.length) return wait;
    for (const key of [n.id, n.repo]) {
      const told = this.told.get(key);
      if (!told) continue;
      const age = now.getTime() - told.pass.getTime();
      const keeps = told.pass === now || (HELD.has(told.wait.cause) && age >= 0 && age < HELD_FILES_MS);
      if (keeps && told.jobs === jobsOf(running)) return told.wait;
      this.told.delete(key);
    }
    return null;
  }
}
