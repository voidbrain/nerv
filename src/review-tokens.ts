/**
 * F-166-T21: the token counts of each repository's review jobs (F-166-T27: and build jobs, activity coding), read from the private harness work-usage store on this
 * Mac (never in git, never sent anywhere but the owner's own dashboard). Node only; the web imports the type alone.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOKEN_ACTIVITIES, type ReviewJobTokens } from './review-marks.ts';

const readJson = (path: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/**
 * F-166-T21: the review jobs (F-166-T27, owner 2026-12-14: and build jobs, activity coding) of the harness work-usage store (project-harness:F-048; `jobs/<id>.json` and
 * `events/<hash>.json` holding { job, usage }) with their input and output tokens summed. A job with no usage event, or
 * one whose counts are unknown, is left out: unknown is never zero. Read locally only; no store gives an empty list.
 */
export function readReviewTokens(store: string): ReviewJobTokens[] {
  let jobFiles: string[], eventFiles: string[];
  try {
    [jobFiles, eventFiles] = [readdirSync(join(store, 'jobs')), readdirSync(join(store, 'events'))];
  } catch {
    return [];
  }
  // tokens: undefined until a usage event counts, null once one is unknown
  const jobs = new Map<
    string,
    { repo: string; activity: ReviewJobTokens['activity']; started: string; tokens?: number | null }
  >();
  for (const f of jobFiles) {
    if (!/^[A-Za-z0-9-]+\.json$/.test(f)) continue;
    const j = readJson(join(store, 'jobs', f));
    const activity = TOKEN_ACTIVITIES.find((a) => a === j?.activity);
    if (!activity || typeof j?.id !== 'string' || typeof j.repository !== 'string') continue;
    if (typeof j.started !== 'string') continue;
    jobs.set(j.id, { repo: j.repository, activity, started: j.started });
  }
  for (const f of eventFiles) {
    const e = readJson(join(store, 'events', f));
    const job = typeof e?.job === 'string' ? jobs.get(e.job) : undefined;
    const u = e?.usage as Record<string, unknown> | undefined;
    if (!job || !u || typeof u !== 'object' || job.tokens === null) continue;
    job.tokens =
      count(u.inputTokens) && count(u.outputTokens) ? (job.tokens ?? 0) + u.inputTokens + u.outputTokens : null;
  }
  return [...jobs.values()]
    .filter((j): j is ReviewJobTokens => typeof j.tokens === 'number')
    .map((j) => ({ repo: j.repo, activity: j.activity, started: j.started, tokens: j.tokens }))
    .sort((a, b) => a.repo.localeCompare(b.repo) || a.started.localeCompare(b.started));
}
