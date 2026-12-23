/**
 * B-536-T02: an approval is recorded first and its action runs right after. When NERV stops in between, nothing runs by
 * itself; once NERV is back as the main base the approval is taken back and the owner reads once that NERV has no
 * record of its run. Any other base cannot know: the main base may have run it since.
 */
import { sortieRef } from './brief.ts';
import { ownerLanguage } from './config.ts';
import { hasExecutor } from './executors.ts';
import type { Ledger } from './ledger.ts';
import type { Lanes } from './lanes.ts';
import type { QueueGrants } from './queue-grants.ts';
import { transaction } from './sqlite-transaction.ts';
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
    tool === 'queue.allow' || tool === 'queue.allow_night'
      ? it
        ? 'La coda chiede di nuovo con una nuova carta.'
        : 'The queue asks again with a new card.'
      : tool === 'queue.start_batch'
        ? it
          ? 'Salva il numero di code per chiedere di nuovo.'
          : 'Save the number of queues to ask again.'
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
  grants(): QueueGrants;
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
 * request's to make (F-123), a queue grant's own approvals have their own path (Store.resumeGrantPushes), and a card made
 * for another base stays with its worker job.
 */
export function closeUnrunApprovals(host: UnrunHost): void {
  const rows = host.db
    .prepare(
      `SELECT a.id,x.id AS actionId,x.tool,x.args,s.id AS sortieId,s.source,s.title FROM approvals a
       JOIN actions x ON x.id=a.action_id JOIN grants g ON g.action_id=x.id JOIN sorties s ON s.id=x.sortie_id
       WHERE a.decision='approve' AND a.source NOT LIKE 'grant:%' AND g.used IS NULL AND g.revoked IS NULL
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
        endQueueGrants(host.grants(), r);
        endRequest(host, r, text);
        host.tell(text);
      });
    } catch (e) {
      failed.push(e);
    }
  }
  if (failed.length) throw failed[0];
}

/** A queue card's grants still wait for it: ended, not refused, so the queue asks again by itself. */
function endQueueGrants(grants: QueueGrants, r: UnrunRow): void {
  if (r.tool !== 'queue.allow' && r.tool !== 'queue.allow_night') return;
  const args = JSON.parse(r.args) as { grant?: string; queues?: { grant?: string }[] };
  for (const { grant } of r.tool === 'queue.allow' ? [args] : (args.queues ?? [])) {
    const g = grant ? grants.standingById(grant) : null;
    if (g?.state === 'proposed') grants.endStanding(g.queue, 'NERV stopped before the approved card ran');
  }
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
