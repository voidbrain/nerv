/**
 * F-166-T17 (owner 2026-12-05: "Gap review all project together?", "maybe a accept button?"): the owner's decision on
 * a Gap review proposal, in NERV's SQLite. Declined hides the proposal while its evidence is unchanged (the key is
 * made from the kind, where and evidence); Accepted keeps the PR its draft record opened, so the row shows it.
 * Operational state, never a source of truth. Plain TypeScript, no framework.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { LiveIndexGapsView } from './workshop-gaps.ts';

export interface GapDecision {
  key: string;
  decision: 'accepted' | 'declined';
  reason: string;
  pr: string | null;
}

export const GAP_KEY = /^[0-9a-f]{16}$/;
const REASON_MAX = 500;
const PR_URL = /^https:\/\/[^\s]{1,300}$/;

/** A decline checked: the proposal's key and an optional reason of up to 500 characters. */
export function parseGapDecline(value: unknown): { key: string; reason: string } {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'key' && k !== 'reason'))
    throw new Error('A decline takes key and reason.');
  if (typeof v.key !== 'string' || !GAP_KEY.test(v.key)) throw new Error('key must name a gap proposal.');
  const reason = v.reason === undefined ? '' : typeof v.reason === 'string' ? v.reason.trim() : null;
  if (reason === null || reason.length > REASON_MAX) throw new Error(`A reason has at most ${REASON_MAX} characters.`);
  return { key: v.key, reason };
}

export class GapDecisionStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS workshop_gap_decisions(key TEXT PRIMARY KEY, decision TEXT NOT NULL, ' +
        'reason TEXT NOT NULL, pr TEXT, updated TEXT NOT NULL)',
    );
  }

  list(): GapDecision[] {
    return this.db
      .prepare('SELECT key, decision, reason, pr FROM workshop_gap_decisions ORDER BY key')
      .all() as unknown as GapDecision[];
  }

  decline(input: unknown, now = new Date()): GapDecision {
    const { key, reason } = parseGapDecline(input);
    this.save({ key, decision: 'declined', reason, pr: null }, now);
    return { key, decision: 'declined', reason, pr: null };
  }

  /** The PR an accepted proposal's draft record opened. */
  accepted(key: string, pr: string, now = new Date()): void {
    if (!GAP_KEY.test(key) || !PR_URL.test(pr)) throw new Error('An accepted gap takes its key and the PR address.');
    this.save({ key, decision: 'accepted', reason: '', pr }, now);
  }

  private save(d: GapDecision, now: Date): void {
    this.db
      .prepare(
        'INSERT INTO workshop_gap_decisions(key, decision, reason, pr, updated) VALUES(?, ?, ?, ?, ?) ' +
          'ON CONFLICT(key) DO UPDATE SET decision = excluded.decision, reason = excluded.reason, pr = excluded.pr, ' +
          'updated = excluded.updated',
      )
      .run(d.key, d.decision, d.reason, d.pr, now.toISOString());
  }
}

/** The Gap review as the owner left it: declined proposals gone, accepted ones with their PR. */
export function applyGapDecisions(view: LiveIndexGapsView, decisions: readonly GapDecision[]): LiveIndexGapsView {
  if (view.state !== 'ready') return view;
  const by = new Map(decisions.map((d) => [d.key, d]));
  return {
    ...view,
    gaps: view.gaps
      .filter((g) => by.get(g.key)?.decision !== 'declined')
      .map((g) => {
        const pr = by.get(g.key)?.pr;
        return pr ? { ...g, pr } : g;
      }),
  };
}
