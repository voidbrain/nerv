/**
 * B-564-T04: a finished job's Open PR card is written down before the job's row ends and struck out once the card is
 * proposed. A crash between the two leaves the note, so the next start proposes the card the job is owed, once.
 * Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { AllowedCodingRepo, CodingJobResult } from './coding-job.ts';
import { AFTER_JOB_MS } from './coding-job-end.ts';
import type { CodingJobHistory } from './coding-job-history.ts';
import type { CodingJobLine } from './coding-job-notice.ts';
import { CARDS_DUE_SCHEMA, type EvaJobs } from './eva-jobs.ts';
import type { JobsOnPrs } from './job-on-pr.ts';
import { proposeJobPr } from './job-pr.ts';
import type { CodingJobDeps } from './coding-job-runner.ts';

/** What the card needs of a job that finished, as the job's end knew it. */
interface CardDue {
  repoId: string;
  /** The job's worktree and branch id; the run's own id is the note's key. */
  jobId: string;
  stepId?: string;
  branch: string;
  worktreePath: string;
  summary: string;
  report: string;
  actedBy: string;
  judged: boolean;
  line: CodingJobLine;
}

const REPORT_BYTES = 20_000;

export class CardsDue {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(CARDS_DUE_SCHEMA);
  }

  /** The job finished and is owed its card, until `paid`. */
  owe(
    runId: string,
    job: {
      repo: AllowedCodingRepo;
      jobId: string;
      stepId?: string;
      res: CodingJobResult;
      actedBy: string;
      judged: boolean;
    },
    line: CodingJobLine,
  ): void {
    const { repo, jobId, stepId, res, actedBy, judged } = job;
    const due: CardDue = {
      repoId: repo.id,
      jobId,
      ...(stepId ? { stepId } : {}),
      branch: res.branch,
      worktreePath: res.worktreePath,
      summary: res.testResult.summary,
      report: (res.testResult.report ?? '').slice(0, REPORT_BYTES),
      actedBy,
      judged,
      line,
    };
    this.db
      .prepare('INSERT OR REPLACE INTO coding_cards_due(run_id, due) VALUES(?, ?)')
      .run(runId, JSON.stringify(due));
  }

  paid(runId: string): void {
    this.db.prepare('DELETE FROM coding_cards_due WHERE run_id = ?').run(runId);
  }

  list(): { runId: string; due: CardDue }[] {
    const rows = this.db.prepare('SELECT run_id, due FROM coding_cards_due ORDER BY run_id').all() as {
      run_id: string;
      due: string;
    }[];
    return rows.map((r) => ({ runId: r.run_id, due: JSON.parse(r.due) as CardDue }));
  }

  private running?: Promise<void>;

  /**
   * At the service's start: each job owed a card gets it (`proposeJobPr` refuses a branch with no commits of its own, a
   * WIP tip, or a PR already; the store a card already), the owner is told in one line, and only then does its
   * repository go: its receipt stays held until here (EvaJobs.recover). One pass at a time; it never rejects.
   */
  propose(
    deps: Pick<CodingJobDeps, 'proposePr' | 'notify' | 'afterJobMs'>,
    repo: (id: string) => AllowedCodingRepo | undefined,
    onPrs: JobsOnPrs,
    jobs: EvaJobs,
    history: CodingJobHistory,
  ): Promise<void> {
    const pass = async () => {
      for (const { runId, due } of this.list()) {
        const where = repo(due.repoId);
        try {
          const res = {
            status: 'completed',
            branch: due.branch,
            worktreePath: due.worktreePath,
            testResult: { passed: true, summary: due.summary, report: due.report },
          } as unknown as CodingJobResult;
          const { jobId, stepId, actedBy, judged } = due;
          const signal = AbortSignal.timeout(deps.afterJobMs ?? AFTER_JOB_MS);
          const job = { repo: where!, jobId, stepId, res, actedBy, judged, signal };
          if (where && (await proposeJobPr(job, due.line, { ...deps, onPrs })))
            deps.notify(
              `Coding job ${runId} (${due.repoId}) had finished when NERV stopped; its Open PR card is proposed now.`,
            );
          const detail = 'Finished before NERV stopped; its Open PR card was taken care of at the next start.';
          history.end(runId, { state: 'completed', result: 'finished', detail });
          jobs.finish(`coding-${runId}`, 'completed', detail);
          this.paid(runId);
        } catch (e) {
          console.error(`Coding job ${runId}: its owed card: ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    };
    const failed = (e: unknown) => console.error(`Owed Open PR cards: ${e instanceof Error ? e.message : String(e)}`);
    return (this.running ??= pass()
      .catch(failed)
      .finally(() => (this.running = undefined)));
  }
}
