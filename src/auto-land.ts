/**
 * F-191-T11: automatic landing covers only the PRs whose push the owner approved (docs/design/F-191-T02.md, build part
 * 7): a `coding.push_pr` card he approved, or one approved by the grant of a queue he saved. Every agent's PR has the
 * owner's account as its author, so the author says nothing; the Ledger does. Any other PR needs Land.
 */
import type { DatabaseSync } from 'node:sqlite';

/** How often the service looks for approved PRs that are ready to land. */
export const AUTO_LAND_MS = 5 * 60_000;

/**
 * F-191-T25: the approvals NERV can tie to the owner: his session on the dashboard, his Telegram, and the grant of a queue
 * he saved (whose hold the caller checks). Any other source, one added later included, needs Land.
 */
const OWNER_SOURCES = ['dashboard', 'telegram'];
const byOwner = (source: string | null): boolean =>
  !!source && (OWNER_SOURCES.includes(source) || source.startsWith('grant:'));

export interface ApprovedPush {
  approvalId: string;
  repo: string;
  pr: number;
  /** The commit the card approved and, when NERV named the PR in its record, NERV's own commit on top of it. */
  heads: string[];
  /** The branch the approved card's PR goes to. */
  base: string | null;
}

/**
 * The pushes that ran after an approval, each with its PR and the heads it left there. F-191-T09: a push onto an open
 * PR's own branch counts only when an approved push opened that PR: its card showed the resolution, not the whole PR.
 */
export function approvedPushes(db: DatabaseSync): ApprovedPush[] {
  const rows = db
    .prepare(
      `SELECT a.id, a.source, e.payload, x.args FROM actions x
       JOIN approvals a ON a.action_id = x.id AND a.decision = 'approve'
       JOIN events e ON e.sortie_id = x.sortie_id AND e.action_id = x.id AND e.kind = 'action.done'
       WHERE x.tool = 'coding.push_pr'`,
    )
    .all() as { id: string; source: string | null; payload: string; args: string }[];
  const pushes = rows.flatMap(({ id, source, payload, args }) => {
    if (!byOwner(source)) return [];
    const { result } = JSON.parse(payload) as {
      result?: { prUrl?: string; head?: string; namedHead?: string } | null;
    };
    const url = /^https:\/\/github\.com\/voidbrain\/([^/]+)\/pull\/(\d+)\/?$/.exec(result?.prUrl ?? '');
    // a push made before F-191-T19 recorded no head: it needs Land
    if (!url || !result?.head) return [];
    const heads = [result.head, ...(result.namedHead ? [result.namedHead] : [])];
    const { baseBranch, existingPrUrl } = JSON.parse(args) as { baseBranch?: unknown; existingPrUrl?: unknown };
    const base = typeof baseBranch === 'string' ? baseBranch.trim() : null;
    const onto = existingPrUrl !== undefined;
    return [{ onto, push: { approvalId: id, repo: url[1]!, pr: Number(url[2]), heads, base } }];
  });
  const opened = pushes.filter((p) => !p.onto).map((p) => p.push);
  return pushes
    .filter(
      (p) => !p.onto || opened.some((o) => o.repo === p.push.repo && o.pr === p.push.pr && o.base === p.push.base),
    )
    .map((p) => p.push);
}
