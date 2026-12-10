/**
 * F-166-T18 (owner 2026-12-05: "1 accept decline per each finding", then "ok" to one PR per panel): the owner's decision
 * on each finding of a review result, in NERV's SQLite. Declined keeps its optional reason and does not come back while
 * the finding is unchanged (the key is made from the project, the review, the finding's id, text and evidence);
 * Accepted keeps the PR its draft record opened (solution.new_record_pr, multi-record form). Operational state, never a
 * source of truth. Plain TypeScript, no framework.
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { LiveIndexHealthView } from './workshop-health.ts';
import { SEND_LIMITS } from './finding-send.ts';

export interface FindingDecision {
  key: string;
  decision: 'accepted' | 'declined';
  reason: string;
  pr: string | null;
}

export const FINDING_KEY = /^[0-9a-f]{16}$/;
const REASON_MAX = SEND_LIMITS.reason;
const DECLINES_MAX = SEND_LIMITS.declined;
const PR_URL = /^https:\/\/[^\s]{1,300}$/;

/**
 * A finding's key: its project, review, id, text and evidence. An id is unique only within one manifest and evidence
 * may be null, so the id alone would let a decline hide another finding; a reworded finding comes back.
 */
export function findingKey(
  repo: string,
  review: string,
  f: { id: string; text: string; evidence: string | null },
): string {
  return createHash('sha256')
    .update(JSON.stringify([repo, review, f.id, f.text, f.evidence]))
    .digest('hex')
    .slice(0, 16);
}

/** Declines checked: 1 to 50 findings by key, each with an optional reason of up to 500 characters. */
export function parseFindingDeclines(value: unknown): { key: string; reason: string }[] {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'declines'))
    throw new Error('Declines take a declines list.');
  if (!Array.isArray(v.declines) || !v.declines.length || v.declines.length > DECLINES_MAX)
    throw new Error(`declines lists 1 to ${DECLINES_MAX} findings.`);
  return v.declines.map((d: unknown) => {
    const x = d as Record<string, unknown> | null;
    if (!x || typeof x !== 'object' || Object.keys(x).some((k) => k !== 'key' && k !== 'reason'))
      throw new Error('A decline takes key and reason.');
    if (typeof x.key !== 'string' || !FINDING_KEY.test(x.key)) throw new Error('key must name a finding.');
    const reason = x.reason === undefined ? '' : typeof x.reason === 'string' ? x.reason.trim() : null;
    if (reason === null || reason.length > REASON_MAX)
      throw new Error(`A reason has at most ${REASON_MAX} characters.`);
    return { key: x.key, reason };
  });
}

export class FindingDecisionStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS workshop_finding_decisions(key TEXT PRIMARY KEY, decision TEXT NOT NULL, ' +
        'reason TEXT NOT NULL, pr TEXT, updated TEXT NOT NULL)',
    );
  }

  list(): FindingDecision[] {
    return this.db
      .prepare('SELECT key, decision, reason, pr FROM workshop_finding_decisions ORDER BY key')
      .all() as unknown as FindingDecision[];
  }

  decline(input: unknown, now = new Date()): FindingDecision[] {
    const out = parseFindingDeclines(input).map((d) => ({ ...d, decision: 'declined' as const, pr: null }));
    for (const d of out) this.save(d, now);
    return out;
  }

  /** The PR the accepted findings' draft records opened. */
  accepted(keys: readonly string[], pr: string, now = new Date()): void {
    if (keys.some((k) => !FINDING_KEY.test(k)) || !PR_URL.test(pr))
      throw new Error('Accepted findings take their keys and the PR address.');
    for (const key of keys) this.save({ key, decision: 'accepted', reason: '', pr }, now);
  }

  private save(d: FindingDecision, now: Date): void {
    this.db
      .prepare(
        'INSERT INTO workshop_finding_decisions(key, decision, reason, pr, updated) VALUES(?, ?, ?, ?, ?) ' +
          'ON CONFLICT(key) DO UPDATE SET decision = excluded.decision, reason = excluded.reason, pr = excluded.pr, ' +
          'updated = excluded.updated',
      )
      .run(d.key, d.decision, d.reason, d.pr, now.toISOString());
  }
}

/** The health view with each finding's key and the owner's decision on it: declined with its reason, accepted with its PR. */
export function applyFindingDecisions(
  view: LiveIndexHealthView,
  decisions: readonly FindingDecision[],
): LiveIndexHealthView {
  if (view.state !== 'ready') return view;
  const by = new Map(decisions.map((d) => [d.key, d]));
  return {
    ...view,
    projects: view.projects.map((p) => ({
      ...p,
      reviews: p.reviews.map((r) =>
        r.runs
          ? {
              ...r,
              runs: r.runs.map((run) =>
                run.findings
                  ? {
                      ...run,
                      findings: run.findings.map((f) => {
                        const key = findingKey(p.repo, r.kind, f);
                        const d = by.get(key);
                        if (!d) return { ...f, key };
                        return d.decision === 'declined'
                          ? { ...f, key, decision: d.decision, reason: d.reason }
                          : { ...f, key, decision: d.decision, ...(d.pr ? { pr: d.pr } : {}) };
                      }),
                    }
                  : run,
              ),
            }
          : r,
      ),
    })),
  };
}
