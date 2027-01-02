/**
 * F-256-T76: how an approval ended, read from the ledger alone, so none ends in silence. Plain TypeScript, no writes.
 */
import type { DatabaseSync } from 'node:sqlite';

/** Why an action that was approved, or waited for it, did not run. */
type Withdrawn = 'unanswered' | 'stopped' | 'taken-back' | 'late';

export interface ApprovalEnd {
  end: 'done' | 'failed' | 'withdrawn';
  /** Why, for what did not end in done: NERV's own words for a `cause`, else what its action recorded. */
  reason?: string;
  cause?: Withdrawn;
  /** It failed with no known outcome: it may have run. */
  unknown?: true;
}

const WHY: Record<'en' | 'it', Record<Withdrawn, string>> = {
  en: {
    'unanswered': 'nobody answered in its time.',
    'stopped': 'the request was stopped before it ran.',
    'taken-back': 'it was taken back before it ran.',
    'late': 'its time to run passed before it started.',
  },
  it: {
    'unanswered': 'nessuno ha risposto in tempo.',
    'stopped': 'la richiesta è stata fermata prima che partisse.',
    'taken-back': 'è stata ritirata prima di partire.',
    'late': 'il tempo per partire è passato prima che iniziasse.',
  },
};

/** What the owner reads of an approval that ended as withdrawn. */
export const withdrawnText = (e: ApprovalEnd, language: 'en' | 'it'): string =>
  e.cause
    ? `${language === 'it' ? 'Non è partita' : 'It did not run'}: ${WHY[language][e.cause]}`
    : (e.reason ?? (language === 'it' ? 'Non è partita.' : 'It did not run.'));

const withdrawn = (cause: Withdrawn): ApprovalEnd => ({ end: 'withdrawn', reason: WHY.en[cause], cause });

/**
 * Null while it waits for its answer or its action may still run, and for the owner's own no: that is his end, not
 * NERV's. What never used its grant did not run, whatever was recorded of it afterwards.
 */
export function approvalEnd(db: DatabaseSync, approvalId: string, now = new Date()): ApprovalEnd | null {
  const a = db
    .prepare(
      `SELECT a.decision,a.action_id AS actionId,s.status,g.revoked,g.used,g.expires FROM approvals a
       JOIN actions x ON x.id=a.action_id JOIN sorties s ON s.id=x.sortie_id LEFT JOIN grants g ON g.action_id=x.id
       WHERE a.id=?`,
    )
    .get(approvalId) as
    | {
        decision: string | null;
        actionId: string;
        status: string;
        revoked: string | null;
        used: string | null;
        expires: string | null;
      }
    | undefined;
  if (a?.decision === 'expired') return withdrawn('unanswered');
  if (a?.decision === 'revoked') return withdrawn('stopped');
  if (a?.decision !== 'approve') return null;
  const ran = db
    .prepare(
      "SELECT kind,payload FROM events WHERE action_id=? AND kind IN ('action.done','action.failed') ORDER BY sequence DESC LIMIT 1",
    )
    .get(a.actionId) as { kind: string; payload: string } | undefined;
  if (ran?.kind === 'action.done') return { end: 'done' };
  const failed = ran && (JSON.parse(ran.payload) as { error?: string; unknown?: boolean });
  if (a.revoked && !a.used) {
    if (failed?.error) return { end: 'withdrawn', reason: failed.error };
    return withdrawn(a.status === 'revoked' ? 'stopped' : 'taken-back');
  }
  if (failed)
    return {
      end: 'failed',
      reason: failed.error || 'It failed without saying why.',
      ...(failed.unknown ? { unknown: true as const } : {}),
    };
  return !a.used && a.expires !== null && a.expires <= now.toISOString() ? withdrawn('late') : null;
}

/** The same for an action; null too when it had no approval. */
export function endOfAction(db: DatabaseSync, actionId: string): ApprovalEnd | null {
  const a = db.prepare('SELECT id FROM approvals WHERE action_id=?').get(actionId) as { id: string } | undefined;
  return a ? approvalEnd(db, a.id) : null;
}
