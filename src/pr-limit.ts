/**
 * B-516-T15: why a coding job's PR did not open, in gh's own words, and the pushes that met GitHub's request limit, which
 * run again once it renews. Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';

const LIMIT = "gh pr create failed: GitHub's request limit is used up, and it renews at ";
/** GitHub's limits renew within the hour; what is taken when it does not say when. */
const RENEWS_MS = 3_600_000;
/** A push that keeps meeting the limit is tried this many times in all. */
const MAX_TRIES = 3;
/** A failure older than this is left to the owner, who opens the PR from the job. */
const KEPT_MS = 24 * 3_600_000;

/**
 * The error of a `gh pr create`: the command's name and what gh said, never Node's own message, which holds every
 * argument and the PR's whole text. A request limit says when it renews: `gh api rate_limit` is not counted itself.
 */
export function prCreateError(e: unknown, options: { cwd: string; env: NodeJS.ProcessEnv }): Error {
  const { stderr, status } = e as { stderr?: unknown; status?: unknown };
  const said = redactOutput(String(stderr ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  if (!/rate limit/i.test(said))
    return new Error(`gh pr create failed: ${said || `gh did not say why (exit code ${String(status ?? 'unknown')})`}`);
  let renews = NaN;
  try {
    const args = ['api', 'rate_limit', '--jq', '.resources.graphql.reset'];
    const stdio: ['ignore', 'pipe', 'ignore'] = ['ignore', 'pipe', 'ignore'];
    renews = Number(execFileSync('gh', args, { ...options, stdio, encoding: 'utf8', timeout: 10_000 }).trim()) * 1000;
  } catch {
    // Not known: the hour below.
  }
  const now = Date.now();
  const known = renews > now && renews <= now + 2 * RENEWS_MS;
  return new Error(LIMIT + new Date(known ? renews : now + RENEWS_MS).toISOString());
}

/** When GitHub's request limit renews, from the error of a push that met it; null for any other error. */
export function limitRenewsAt(error: string): Date | null {
  const at = error.startsWith(LIMIT) ? new Date(error.slice(LIMIT.length).split(/\s/)[0]!) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** A push that met the limit; `source`: who approved it (`grant:<id>`, or the owner). */
export interface LimitedPush {
  actionId: string;
  sortieId: string;
  args: string;
  source: string;
  error: string;
}

/**
 * The pushes to try again now: their branch's newest push met the limit, which has renewed, less than a day ago and not
 * for the third time. A newer push or card of the branch, the owner's own too, takes their place.
 */
export function limitedPushes(db: DatabaseSync, now: Date): LimitedPush[] {
  // CROSS JOIN: SQLite then reads the few pushes first, each with its own events, and never every event.
  const rows = db
    .prepare(
      `SELECT x.id AS actionId, x.sortie_id AS sortieId, x.args, a.source, json_extract(x.args,'$.branch') AS branch,
        json_extract(e.payload,'$.error') AS error
       FROM actions x CROSS JOIN events e ON e.sortie_id = x.sortie_id AND e.action_id = x.id JOIN approvals a ON a.action_id = x.id
       WHERE x.tool = 'coding.push_pr' AND e.kind = 'action.failed' AND e.created > ? AND json_extract(e.payload,'$.error') LIKE ? || '%'
       AND NOT EXISTS (SELECT 1 FROM actions n WHERE n.tool = x.tool AND n.rowid > x.rowid
        AND json_extract(n.args,'$.branch') = json_extract(x.args,'$.branch') AND json_extract(n.args,'$.worktreePath') = json_extract(x.args,'$.worktreePath'))`,
    )
    .all(new Date(now.getTime() - KEPT_MS).toISOString(), LIMIT) as unknown as (LimitedPush & { branch: string })[];
  return rows.filter((r) => limitRenewsAt(r.error)! <= now && triesAgain(db, r.branch, r.error));
}

/** Whether a push whose error this is runs again by itself: it met the limit, and its tries are not used up. */
export function triesAgain(db: DatabaseSync, branch: string, error: string): boolean {
  if (!limitRenewsAt(error)) return false;
  const { n } = db
    .prepare(
      "SELECT count(*) AS n FROM actions x CROSS JOIN events e ON e.sortie_id = x.sortie_id AND e.action_id = x.id AND e.kind = 'action.failed' WHERE x.tool = 'coding.push_pr' AND json_extract(x.args,'$.branch') = ? AND json_extract(e.payload,'$.error') LIKE ? || '%'",
    )
    .get(branch, LIMIT) as { n: number };
  return n < MAX_TRIES;
}
