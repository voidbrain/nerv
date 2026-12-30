import type { DatabaseSync } from 'node:sqlite';
import { codingJobStepsSchema } from './coding-job-steps.ts';
import { EvaJobs } from './eva-jobs.ts';
import { JobsOnPrs } from './job-on-pr.ts';

/**
 * F-090-T14: OpenCode talks to Ollama directly, so the brain's per-model budget never sees its calls. A job on a local
 * model writes its lease here for its whole run; the service reads it before each model call and the brain counts it.
 * Operational state only: a lease dies with its job, and a service start clears what a crash left.
 */
export const LEASES_SCHEMA = `CREATE TABLE IF NOT EXISTS coding_model_leases(
  job_id TEXT PRIMARY KEY,
  model TEXT NOT NULL,
  started TEXT NOT NULL)`;

/** B-444-T11: the tables of the jobs that run here and their receipts, made while the Store opens. */
export function codingJobsSchema(db: DatabaseSync): void {
  new EvaJobs(db);
  codingJobStepsSchema(db);
  new JobsOnPrs(db);
  db.exec(LEASES_SCHEMA);
}
