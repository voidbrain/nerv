/**
 * F-240-T05 (docs/decisions/verify-job.md): the body of the verify job. For the `implemented` steps of one landed
 * train it reads the evidence with src/queue-sweep.ts, adds the flake-history and live-wiring checks, and ends each step
 * in exactly one outcome: closed with evidence, handed to the owner with copy-paste instructions, or open with a dated
 * reason. Never closes on a guess. Plain TypeScript; the checks and the evidence are passed in.
 */
import { ownerOnly, readSweepEvidence, sweepProposal, type StepEvidence, type SweepItem } from './queue-sweep.ts';
import type { QueueBatch, QueueStore } from './queue-store.ts';
import type { DatabaseSync } from 'node:sqlite';
import { readLandingRows } from './landing-zone.ts';
import { flakeReason } from './verify-checks.ts';

export interface VerifyOutcome {
  step: string;
  outcome: 'closed' | 'owner' | 'open';
  /** The dated line for the step's acceptance. */
  line: string;
  pr: number | null;
  runs: number[];
  /** Outcome `owner` only: what the owner pastes and what to expect. */
  instructions?: string;
}

export interface VerifyDeps {
  /** YYYY-MM-DD, for the dated lines. */
  today: string;
  /** The steps' evidence (default: through gh, `readSweepEvidence`). */
  evidence?(batch: QueueBatch): Promise<ReadonlyMap<string, StepEvidence>>;
  /** A reason when a flake record is open against the step, or its CI history shows a flake; null when clean. */
  flake(step: string): Promise<string | null>;
  /** A reason when the step's work is not reachable from the running service; null when wired. */
  wiring(step: string): Promise<string | null>;
  /** Waits this many ms (default: a timer); the tests pass none. */
  wait?(ms: number): Promise<void>;
  /** How many times a step whose CI on main is still running is looked at again (default CI_ATTEMPTS). */
  ciAttempts?: number;
  /** The wait between those looks (default CI_WAIT_MS). */
  ciWaitMs?: number;
}

/** An hour in all; every look reads each waiting step through gh again. */
const CI_ATTEMPTS = 12;
const CI_WAIT_MS = 5 * 60_000;

/** The done queue steps of voidbrain/`repo` whose PR is one of `prs`, with their PR number. */
export function doneStepPrs(db: DatabaseSync, repo: string, prs: readonly number[]): Map<string, number> {
  const found = new Map<string, number>();
  const pick = db.prepare("SELECT step FROM queue_steps WHERE state = 'done' AND pr = ? AND step LIKE ?");
  for (const pr of prs) for (const r of pick.all(pr, `${repo}:%`) as { step: string }[]) found.set(r.step, pr);
  return found;
}

export interface VerifySource {
  db: DatabaseSync;
  /** The lander's rows; null when they could not be read. */
  landings?(): readonly { id: number; repo: string; pr: number; state: string }[] | null;
  verifyFromNow?: boolean;
  startVerify?(job: { repo: string; steps: string[] }, prs: ReadonlyMap<string, number>): Promise<void>;
}

/**
 * F-240-T02: after a train landed, one verify job per repository runs for the queue steps whose PRs it merged
 * (docs/decisions/verify-job.md). It runs beside the supervisor's pass, because it waits for CI on main and the queues
 * must not. Each lander row is handled once, kept across restarts; a merged row whose PR belongs to no queue step is
 * marked and starts nothing. Rows are marked when their job ends, so one that failed or was cut off by a restart runs
 * again. Rows that land while a repository's job runs wait for the next one.
 */
export class VerifyJobs {
  private readonly store: QueueStore;
  private readonly running = new Set<string>();
  constructor(store: QueueStore) {
    this.store = store;
  }

  pass({ db, landings, verifyFromNow, startVerify }: VerifySource): void {
    if (!landings || !startVerify) return;
    const all = landings();
    if (!all) return;
    const merged = all.filter((l) => l.state === 'merged');
    const seen = this.store.verifiedLandings();
    if (verifyFromNow && !seen.has(0)) {
      this.store.markVerified([0, ...merged.map((l) => l.id)]);
      return;
    }
    const byRepo = new Map<string, typeof merged>();
    for (const l of merged)
      if (!seen.has(l.id) && !this.running.has(l.repo)) byRepo.set(l.repo, [...(byRepo.get(l.repo) ?? []), l]);
    for (const [repo, rows] of byRepo) {
      const prs = rows.map((r) => r.pr);
      const steps = this.store.doneStepsOfPrs(repo, prs);
      const ids = rows.map((r) => r.id);
      if (!steps.length) {
        this.store.markVerified(ids);
        continue;
      }
      this.running.add(repo);
      void startVerify({ repo, steps }, doneStepPrs(db, repo, prs))
        .then(() => this.store.markVerified(ids))
        .catch((e: unknown) =>
          console.error(
            `Verify job for ${repo} did not finish: ${e instanceof Error ? e.message : String(e)}; tried again.`,
          ),
        )
        .finally(() => this.running.delete(repo));
    }
  }
}

/**
 * What the running service gives the supervisor (F-240-T05): the lander's rows, read from the database the nervous
 * process writes them to, and the job. The first pass counts the rows that exist as handled (`verifyFromNow`). The
 * flake-history and live-wiring checks have no source yet, so they name that and no step closes on them.
 */
export function verifyWiring(db: () => DatabaseSync | null) {
  return {
    landings: () => readLandingRows(db()),
    verifyFromNow: true,
    startVerify: async (job: { repo: string; steps: string[] }, prs: ReadonlyMap<string, number>) => {
      const outcomes = await runVerify(job.steps, prs, {
        today: new Date().toISOString().slice(0, 10),
        flake: async () => 'the flake-history check is not connected to a source yet',
        wiring: async () => 'the live-wiring check is not connected to a source yet',
      });
      console.log(verifyReport(job.repo, outcomes));
    },
  };
}

/** The steps as a batch-shaped list, which is all `readSweepEvidence` and `sweepProposal` need. */
function asBatch(steps: readonly string[], prs: ReadonlyMap<string, number | null>): QueueBatch {
  return {
    queue: 0,
    batch: 0,
    steps: steps.map((s) => ({ step: s, state: 'done', pr: prs.get(s) ?? null })),
  } as unknown as QueueBatch;
}

function ownerInstructions(item: SweepItem): string {
  return [
    `Check ${item.step}${item.pr ? ` (PR #${item.pr})` : ''}: ${item.reason}.`,
    `Do the check it names, then paste in chat: "${item.step} checked ok" with what you saw, or "${item.step} failed" with what went wrong.`,
    'Expected: the behaviour its acceptance describes.',
  ].join('\n');
}

const CI_RUNNING = 'CI on main is still running';

export async function runVerify(
  steps: readonly string[],
  prs: ReadonlyMap<string, number | null>,
  deps: VerifyDeps,
): Promise<VerifyOutcome[]> {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref()));
  let outcomes = await judge(steps, prs, deps);
  // A train is looked at right after it lands, when CI on main has hardly begun: wait for that run, then look again.
  for (let attempt = 0; attempt < (deps.ciAttempts ?? CI_ATTEMPTS); attempt++) {
    const pending = outcomes.filter((o) => o.outcome === 'open' && o.line.endsWith(`${CI_RUNNING}.`));
    if (!pending.length) break;
    await wait(deps.ciWaitMs ?? CI_WAIT_MS);
    const again = new Map(
      (
        await judge(
          pending.map((o) => o.step),
          prs,
          deps,
        )
      ).map((o) => [o.step, o]),
    );
    outcomes = outcomes.map((o) => again.get(o.step) ?? o);
  }
  return outcomes;
}

async function judge(
  steps: readonly string[],
  prs: ReadonlyMap<string, number | null>,
  deps: VerifyDeps,
): Promise<VerifyOutcome[]> {
  const batch = asBatch(steps, prs);
  const evidence = await (deps.evidence ?? ((b: QueueBatch) => readSweepEvidence(b)))(batch);
  const out: VerifyOutcome[] = [];
  for (const item of sweepProposal(batch, evidence)) {
    const base = { step: item.step, pr: item.pr, runs: item.runs };
    if (item.verdict === 'keep') {
      if (ownerOnly(item))
        out.push({
          ...base,
          outcome: 'owner',
          line: `${deps.today}, needs the owner: ${item.reason}.`,
          instructions: ownerInstructions(item),
        });
      else out.push({ ...base, outcome: 'open', line: `${deps.today}, kept implemented: ${item.reason}.` });
      continue;
    }
    const problem =
      flakeReason(evidence.get(item.step)?.runs ?? null, []) ??
      (await deps.flake(item.step)) ??
      (await deps.wiring(item.step));
    if (problem) out.push({ ...base, outcome: 'open', line: `${deps.today}, kept implemented: ${problem}.` });
    else out.push({ ...base, outcome: 'closed', line: `${deps.today}, closed with evidence: ${item.reason}.` });
  }
  return out;
}

/** The job's report: one line per step. */
export function verifyReport(repo: string, outcomes: readonly VerifyOutcome[]): string {
  return [
    `Verify job, ${repo}: ${outcomes.length} step${outcomes.length === 1 ? '' : 's'}`,
    ...outcomes.map(
      (o) =>
        `${o.outcome} ${o.step}${o.pr ? ` · #${o.pr}` : ''} · ${o.line}${o.instructions ? `\n${o.instructions}` : ''}`,
    ),
  ].join('\n');
}
