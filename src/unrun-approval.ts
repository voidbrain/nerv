/**
 * B-536-T02: an approval is recorded first and its action runs right after. When NERV stops in between, nothing runs by
 * itself; once NERV is back as the main base the approval is taken back and the owner reads once that NERV has no
 * record of its run. Any other base cannot know: the main base may have run it since.
 */
import { sortieRef } from './brief.ts';
import { ownerLanguage } from './config.ts';
import { hasExecutor } from './executors.ts';
import type { Ledger } from './ledger.ts';
import { DROPPED_FROM_LINE } from './ledger-approvals.ts';
import type { Lanes } from './lanes.ts';
import { transaction } from './sqlite-transaction.ts';
import { SWEEP_SOURCE } from './sweep-pr.ts';
import { MISATO_SOURCE, OWNER_SOURCE } from './store.ts';
import { PRESS_SOURCE } from './store-sorties.ts';
import type { DatabaseSync } from 'node:sqlite';

/**
 * What the owner reads, in NERV's language: the request, what NERV knows, and how to ask again. It never says that
 * nothing happened (B-576): in a database restored from an older copy the action may have run.
 */
export function unrunText(title: string, tool: string, sortieId: string, language: 'it' | 'en'): string {
  const it = language === 'it';
  const again =
    tool === 'queue.start_batch'
      ? it
        ? 'Per chiedere di nuovo premi Metti in pausa e poi Riprendi sulla coda nel River.'
        : 'To ask again, press Pause, then Resume, on the queue in the River.'
      : it
        ? `Prima di chiederlo di nuovo, guarda la sua richiesta ${sortieRef(sortieId)}e quelle più nuove per lo stesso lavoro, e controlla se è già stato fatto.`
        : `Before you ask for it again, look at its request ${sortieRef(sortieId)}and at newer ones for the same work, and check whether it is already done.`;
  const what = title.slice(0, 120);
  return it
    ? `Hai approvato “${what}”, ma NERV si è fermato e non gli risulta che sia partito, quindi ha ritirato la tua approvazione. ${again}`
    : `You approved “${what}”, but NERV stopped and has no record that it ran, so it took your approval back. ${again}`;
}

export interface UnrunHost {
  readonly db: DatabaseSync;
  readonly home?: string;
  readonly ledger: Ledger;
  /** Read only when a lane's card is taken back: the first read creates the lanes table (B-444-T11). */
  lanes(): Lanes;
  /** This base is the main one now. */
  active(): boolean;
  workerCard(approvalId: string): boolean;
  tell(message: string): void;
}

interface UnrunRow {
  id: string;
  actionId: string;
  tool: string;
  args: string;
  sortieId: string;
  source: string;
  title: string;
}

/** Revokes the unused grant, records the action as failed and gives the owner's text; null when there was none. */
function takeBack(
  host: UnrunHost,
  r: { actionId: string; tool: string; args: Record<string, unknown>; sortieId: string; title: string },
) {
  if (!host.ledger.revokeUnrun(r.actionId)) return null;
  const text = unrunText(r.title, r.tool, r.sortieId, ownerLanguage(host.home));
  host.ledger.finished(r.sortieId, r.actionId, r.tool, { error: text });
  if (r.tool === 'lane.approve') host.lanes().releaseCard(String(r.args.laneId));
  return text;
}

/**
 * For every open request, on the main base only (Store.closeUnrunApprovals). An outside (MCP) tool's call is the resumed
 * request's to make (F-123), a queue grant's own approvals have their own path (Store.resumeGrantPushes), as has the closing
 * sweep's PR (src/sweep-pr.ts), and a card made for another base stays with its worker job.
 */
export function closeUnrunApprovals(host: UnrunHost): void {
  const rows = host.db
    .prepare(
      `SELECT a.id,x.id AS actionId,x.tool,x.args,s.id AS sortieId,s.source,s.title FROM approvals a
       JOIN actions x ON x.id=a.action_id JOIN grants g ON g.action_id=x.id JOIN sorties s ON s.id=x.sortie_id
       WHERE a.decision='approve' AND a.source NOT LIKE 'grant:%' AND a.source <> '${SWEEP_SOURCE}' AND g.used IS NULL AND g.revoked IS NULL
       AND s.status='open' ORDER BY a.decided`,
    )
    .all() as unknown as UnrunRow[];
  const failed: unknown[] = [];
  for (const r of rows) {
    if (!hasExecutor(r.tool) || host.workerCard(r.id)) continue;
    // One transaction: the revoked grant and the message, so a base that starts many times says it once.
    // One that fails holds back no other; the caller tries again.
    try {
      transaction(host.db, () => {
        const text = takeBack(host, { ...r, args: JSON.parse(r.args) as Record<string, unknown> });
        if (!text) return;
        endRequest(host, r, text);
        host.tell(text);
      });
    } catch (e) {
      failed.push(e);
    }
  }
  if (failed.length) throw failed[0];
}

/**
 * The request ends as failed once each of its cards came to this. With any other card, waiting or answered, a chat
 * request resumes as usual and reads this action as not run; a proposal closes when all its cards are decided.
 */
function endRequest(host: UnrunHost, r: UnrunRow, text: string): void {
  const other = host.db
    .prepare(
      `SELECT 1 FROM approvals a JOIN actions x ON x.id=a.action_id LEFT JOIN grants g ON g.action_id=x.id
       WHERE x.sortie_id=? AND NOT (a.decision IS 'approve' AND g.used IS NULL AND g.revoked IS NOT NULL)`,
    )
    .get(r.sortieId);
  if (other) return;
  if (r.source === MISATO_SOURCE) host.ledger.closeInterrupted(r.sortieId, text);
  else if ([OWNER_SOURCE, PRESS_SOURCE, 'instrumentality', 'marduk'].includes(r.source))
    host.ledger.close(r.sortieId, 'failed');
}

/** The owner's text for an approval taken back this way: what any later answer to its card reads. */
export function unrunAnswer(db: DatabaseSync, approvalId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT e.payload FROM approvals a JOIN grants g ON g.action_id=a.action_id JOIN events e ON e.action_id=a.action_id
       WHERE a.id=? AND a.decision='approve' AND g.used IS NULL AND g.revoked IS NOT NULL AND e.kind='action.failed'
       ORDER BY e.sequence LIMIT 1`,
    )
    .get(approvalId) as { payload: string } | undefined;
  return row && (JSON.parse(row.payload) as { error: string }).error;
}

export interface ApprovalEnd {
  end: 'done' | 'failed' | 'withdrawn';
  /** Why, for what did not end in done. */
  reason?: string;
}

/**
 * F-256-T76: how an approval ended, read from the ledger alone, so none ends in silence. Null while it waits for its
 * answer or its action is still to run, and for the owner's own no: that is his end, not NERV's.
 */
export function approvalEnd(db: DatabaseSync, approvalId: string): ApprovalEnd | null {
  const a = db
    .prepare(
      `SELECT a.decision,a.action_id AS actionId,s.status,g.revoked,g.used FROM approvals a
       JOIN actions x ON x.id=a.action_id JOIN sorties s ON s.id=x.sortie_id LEFT JOIN grants g ON g.action_id=x.id
       WHERE a.id=?`,
    )
    .get(approvalId) as
    | { decision: string | null; actionId: string; status: string; revoked: string | null; used: string | null }
    | undefined;
  if (!a?.decision) return null;
  if (a.decision === 'expired') return { end: 'withdrawn', reason: 'Nobody answered in its time.' };
  const ran = db
    .prepare(
      "SELECT kind,payload FROM events WHERE action_id=? AND kind IN ('action.done','action.failed') ORDER BY sequence DESC LIMIT 1",
    )
    .get(a.actionId) as { kind: string; payload: string } | undefined;
  if (ran?.kind === 'action.done') return { end: 'done' };
  if (ran) {
    const error = (JSON.parse(ran.payload) as { error?: string }).error;
    return { end: 'failed', reason: error || 'It failed without saying why.' };
  }
  if (a.revoked && !a.used) {
    const dropped = db
      .prepare("SELECT 1 FROM events WHERE action_id=? AND kind='grant.denied' AND payload LIKE ?")
      .get(a.actionId, `%${DROPPED_FROM_LINE}%`);
    if (dropped) return { end: 'withdrawn', reason: DROPPED_FROM_LINE };
    return {
      end: 'withdrawn',
      reason: a.status === 'revoked' ? 'The request was stopped before it ran.' : 'It was taken back before it ran.',
    };
  }
  if (a.decision === 'revoked') return { end: 'withdrawn', reason: 'The request was stopped before it ran.' };
  return null;
}

/**
 * Claims a resume. An approved action of NERV's own that has not run by then never will: the request goes on reading
 * that it did not run, so a later Approve must not run it. Without the main role the request waits (null).
 */
export function claimResume(host: UnrunHost, sortieId: string): ReturnType<Ledger['claimResume']> {
  const unused = host.db
    .prepare(
      `SELECT a.id,x.id AS actionId FROM approvals a JOIN actions x ON x.id=a.action_id JOIN grants g ON g.action_id=x.id
       WHERE x.sortie_id=? AND a.decision='approve' AND g.used IS NULL AND g.revoked IS NULL`,
    )
    .all(sortieId) as { id: string; actionId: string }[];
  if (unused.length && !host.active()) return null;
  const others = new Set(unused.filter((r) => host.workerCard(r.id)).map((r) => r.actionId));
  return transaction(host.db, () => {
    const claim = host.ledger.claimResume(sortieId);
    if (!claim) return null;
    const { title } = host.db.prepare('SELECT title FROM sorties WHERE id=?').get(sortieId) as { title: string };
    const decisions = claim.decisions.map((d) => {
      const text =
        d.notRun && hasExecutor(d.tool) && !others.has(d.actionId) ? takeBack(host, { ...d, sortieId, title }) : null;
      return text ? { ...d, error: text } : d;
    });
    return { ...claim, decisions };
  });
}
