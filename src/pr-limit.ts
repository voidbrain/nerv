/**
 * B-516-T15: why a coding job's PR did not open, in gh's own words, and the pushes that met GitHub's request limit, which
 * run again once it renews. Plain TypeScript.
 */
import { execFileSync } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';
import { limitOf } from './github-limit.ts';

const LIMIT = "gh pr create failed: GitHub's request limit is used up, and it renews at ";
/** GitHub refused although its own answer says that requests are left: seen for a moment, and for calls too close together. */
const PASSING = 'gh pr create failed: GitHub refused it for its request limit, with requests left, at ';
/** GitHub's limits renew within the hour; what is taken when it does not say when. */
const RENEWS_MS = 3_600_000;
/**
 * After a passing refusal: how long before each further try. No push is tried more often. GitHub answers from two counts
 * that renew at different times, so what is left may be the other count's: the last wait reaches past a whole hour.
 */
const WAITS_MS = [60_000, 3 * 60_000, 10 * 60_000, RENEWS_MS];
/** A failure older than this is left to the owner, who opens the PR from the job. */
const KEPT_MS = 24 * 3_600_000;

/**
 * What a refused `gh pr create` comes to: the PR's address when it opened after all, or the error to save: the command's
 * name and what gh said, never Node's own message, which holds every argument and the PR's whole text.
 */
export function prCreateRefused(
  e: unknown,
  pr: { branch: string; baseBranch: string },
  options: { cwd: string; env: NodeJS.ProcessEnv },
): string | Error {
  const { stderr, status } = e as { stderr?: unknown; status?: unknown };
  const said = redactOutput(String(stderr ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
  if (!/rate limit/i.test(said))
    return new Error(`gh pr create failed: ${said || `gh did not say why (exit code ${String(status ?? 'unknown')})`}`);
  const api = (...args: string[]): string => {
    try {
      const stdio: ['ignore', 'pipe', 'ignore'] = ['ignore', 'pipe', 'ignore'];
      return execFileSync('gh', ['api', ...args], { ...options, stdio, encoding: 'utf8', timeout: 10_000 });
    } catch (failed) {
      // A refused question still prints its headers.
      return String((failed as { stdout?: unknown }).stdout ?? '');
    }
  };
  // By REST, which has a limit of its own. The caller deletes the branch after a failure, which would close such a PR.
  const query = `state=open&head={owner}:${encodeURIComponent(pr.branch)}&base=${encodeURIComponent(pr.baseBranch)}`;
  const open = api(`repos/{owner}/{repo}/pulls?${query}`, '--jq', '.[0].html_url // empty').trim();
  if (/^https:\/\/\S+\/pull\/\d+$/.test(open)) return open;
  const limit = limitOf(api('graphql', '-i', '-f', 'query={rateLimit{remaining resetAt}}'));
  const now = Date.now();
  if (limit && limit.remaining > 0) return new Error(PASSING + new Date(now).toISOString());
  const renews = limit?.resetAt ?? NaN;
  const known = renews > now && renews <= now + 2 * RENEWS_MS;
  return new Error(LIMIT + new Date(known ? renews : now + RENEWS_MS).toISOString());
}

/**
 * When a push with this error may be tried again, after `tries` tries that met the limit: once it renews, or a little
 * later when requests were left. Null for any other error, and once the tries are used up.
 */
export function limitTryAt(error: string, tries: number): Date | null {
  const wait = WAITS_MS[tries - 1];
  const prefix = [LIMIT, PASSING].find((p) => error.startsWith(p));
  if (!prefix || wait === undefined) return null;
  const at = Date.parse(error.slice(prefix.length).split(/\s/)[0]!);
  return Number.isNaN(at) ? null : new Date(prefix === PASSING ? at + wait : at);
}

/** An event's error is one of the two; bound to LIMIT and PASSING. */
const MET = `(json_extract(e.payload,'$.error') LIKE ? || '%' OR json_extract(e.payload,'$.error') LIKE ? || '%')`;

/** A push that met the limit; `source`: who approved it (`grant:<id>`, or the owner). */
export interface LimitedPush {
  actionId: string;
  sortieId: string;
  args: string;
  source: string;
  error: string;
}

/**
 * The pushes to try again now: their branch's newest push met the limit, which has renewed, less than a day ago and with
 * tries left. A newer push or card of the branch, the owner's own too, takes their place.
 */
export function limitedPushes(db: DatabaseSync, now: Date): LimitedPush[] {
  // CROSS JOIN: SQLite then reads the few pushes first, each with its own events, and never every event.
  const rows = db
    .prepare(
      `SELECT x.id AS actionId, x.sortie_id AS sortieId, x.args, a.source, json_extract(x.args,'$.branch') AS branch,
        json_extract(e.payload,'$.error') AS error
       FROM actions x CROSS JOIN events e ON e.sortie_id = x.sortie_id AND e.action_id = x.id JOIN approvals a ON a.action_id = x.id
       WHERE x.tool = 'coding.push_pr' AND e.kind = 'action.failed' AND e.created > ? AND ${MET}
       AND NOT EXISTS (SELECT 1 FROM actions n WHERE n.tool = x.tool AND n.rowid > x.rowid
        AND json_extract(n.args,'$.branch') = json_extract(x.args,'$.branch') AND json_extract(n.args,'$.worktreePath') = json_extract(x.args,'$.worktreePath'))`,
    )
    .all(new Date(now.getTime() - KEPT_MS).toISOString(), LIMIT, PASSING) as unknown as (LimitedPush & {
    branch: string;
  })[];
  return rows.filter((r) => {
    const at = nextTry(db, r.branch, r.error);
    return at !== null && at <= now;
  });
}

/** When a push whose error this is runs again by itself; null when it does not. */
export function nextTry(db: DatabaseSync, branch: string, error: string): Date | null {
  if (!limitTryAt(error, 1)) return null;
  const { n } = db
    .prepare(
      `SELECT count(*) AS n FROM actions x CROSS JOIN events e ON e.sortie_id = x.sortie_id AND e.action_id = x.id AND e.kind = 'action.failed' WHERE x.tool = 'coding.push_pr' AND json_extract(x.args,'$.branch') = ? AND ${MET}`,
    )
    .get(branch, LIMIT, PASSING) as { n: number };
  return limitTryAt(error, n);
}
