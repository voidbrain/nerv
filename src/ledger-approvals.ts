import { isKept } from './kept-here.ts';
import type { Kept } from './kept-requests.ts';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { MAX_SPEAR_HAPPENED, type EventKind, type EventPayloads, type Happened } from './events.ts';
import type { Tool } from './policy.ts';
import type { Approval, Card, Decision } from './ledger.ts';
import { argsHash } from './ledger.ts';

/** F-256-T76: why an approval waiting in line ended without running (read by approvalEnd). */
export const DROPPED_FROM_LINE = 'It did not start: it was dropped from the line.';

const iso = (now: Date, plus = 0) => new Date(now.getTime() + plus).toISOString();

export interface LedgerApprovalHost {
  readonly db: DatabaseSync;
  readonly tools: ReadonlyMap<string, Tool>;
  readonly grantTtlMs: number;
  tx<T>(fn: () => T): T;
  event<K extends EventKind>(
    sortieId: string,
    actionId: string | null,
    kind: K,
    payload: EventPayloads[K],
    now: Date,
  ): void;
  issue(actionId: string, tool: string, args: Record<string, unknown>, sortieId: string, now: Date): string;
  /** B-598: the arguments an action runs with; `kept` is what the database has of them. */
  argsOf(actionId: string, kept: string): Record<string, unknown>;
  secretLost(actionId: string): boolean;
}

/** F-011-T08: a card as it was shown: any change to it or to its end is another version. */
export const cardVersion = (a: Pick<Approval, 'id' | 'card' | 'expires'>): string =>
  createHash('sha256')
    .update(JSON.stringify([a.id, a.card, a.expires]))
    .digest('hex');

/** The executor's check said no: the grant was not used for this call. */
export class GrantDenied extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`A.T. Field denied: ${reason}.`);
    this.name = 'GrantDenied';
    this.reason = reason;
  }
}

/**
 * F-011-T18: for a query over `events`: not a request that was stopped before Misato answered. The owner's words of one
 * he took back were wrong, so no later question and no digest is told of them.
 */
export const NOT_TAKEN_BACK =
  "NOT EXISTS (SELECT 1 FROM sorties t WHERE t.id=events.sortie_id AND t.status='revoked' AND NOT EXISTS (SELECT 1 FROM events a WHERE a.sortie_id=t.id AND a.kind='misato.reply'))";

/** F-011-T20: the owner named Local for this sortie's request, or first with an answer in it; or a list it read shows one. */
export const AS_LOCAL =
  "SELECT 1 FROM events WHERE sortie_id=? AND ((kind IN ('misato.request','misato.answered','sortie.kept') AND json_extract(payload,'$.route')='local') OR (kind='action.done' AND payload LIKE '%\"kept\":\"local\"%')) LIMIT 1";
/** F-154-T08: another base asked this sortie's request, or its answer, its result or its chat is in it. */
export const FROM_PEER =
  "SELECT 1 FROM events WHERE sortie_id=? AND (kind IN ('kaji.forwarded','kaji.answered','kaji.result') OR (kind='misato.request' AND json_extract(payload,'$.conversation') LIKE 'kaji:%') OR (kind='action.done' AND (json_extract(payload,'$.tool')='fleet.chat' OR payload LIKE '%\"kept\":\"peer\"%'))) LIMIT 1";
/** F-011-T20: whether the words of the request whose id starts so are not for a cloud model; `read` gets their ids. */
export function keptOf(db: DatabaseSync, id: string, read: string[] = []): Kept | undefined {
  if (!/^[0-9a-f-]{8,36}$/.test(id)) return undefined;
  const rows = db.prepare('SELECT id FROM sorties WHERE id LIKE ?').all(id + '%') as { id: string }[];
  read.push(...rows.map((r) => r.id));
  if (rows.some((r) => isKept(db, r.id))) return 'picture';
  if (rows.some((r) => db.prepare(AS_LOCAL).get(r.id))) return 'local';
  return rows.some((r) => db.prepare(FROM_PEER).get(r.id)) ? 'peer' : undefined;
}
/** B-598-T02: a query that has a row when a secret is hidden in a request, its reply or what it did. */
export const HIDES_SECRET =
  "SELECT 1 FROM events WHERE sortie_id=? AND kind IN ('misato.request','misato.reply','action.done') AND json_extract(payload,'$.hidden')=1 LIMIT 1";

export class LedgerApprovals {
  private readonly host: LedgerApprovalHost;
  constructor(host: LedgerApprovalHost) {
    this.host = host;
  }
  pendingApprovals(now = new Date(), limit = 5, offset = 0): Approval[] {
    // Up to 20: one Instrumentality night can propose 10 facts, sent to the owner as one bundled card (F-022).
    if (!Number.isInteger(limit) || limit < 1 || limit > 20 || !Number.isInteger(offset) || offset < 0)
      throw new Error('Invalid approval page.');
    return (
      this.host.db
        .prepare(
          `SELECT a.id,a.card,a.expires,a.decision,x.created FROM approvals a JOIN actions x ON x.id=a.action_id
           WHERE a.decision IS NULL AND a.expires>? ORDER BY a.expires,a.rowid LIMIT ? OFFSET ?`,
        )
        .all(iso(now), limit, offset) as {
        id: string;
        card: string;
        expires: string;
        decision: null;
        created: string;
      }[]
    ).map((r) => {
      const card = JSON.parse(r.card) as Card;
      const tool = card.tool === 'kaji.run' ? String(card.args.tool) : card.tool;
      return { ...r, card, undo: this.host.tools.get(tool)?.inverse ?? null };
    });
  }
  /** F-042: open clarification questions currently waiting for the owner's answer. */
  waitingQuestions(now = new Date(), limit = 10): { sortieId: string; title: string; text: string; expires: string }[] {
    const rows = this.host.db
      .prepare(
        `SELECT s.id AS sortie_id,s.title,q.payload FROM sorties s JOIN events q ON q.sortie_id=s.id
         WHERE s.status='open' AND q.kind='misato.asked'
         AND q.sequence=(SELECT max(sequence) FROM events e WHERE e.sortie_id=s.id AND e.kind='misato.asked')
         AND q.sequence>coalesce((SELECT max(sequence) FROM events a WHERE a.sortie_id=s.id AND a.kind='misato.answered'),0)
         ORDER BY q.sequence DESC LIMIT ?`,
      )
      .all(limit) as { sortie_id: string; title: string; payload: string }[];
    const at = iso(now);
    return rows.flatMap((r) => {
      const p = JSON.parse(r.payload) as { text: string; expires: string };
      return p.expires > at ? [{ sortieId: r.sortie_id, title: r.title, text: p.text, expires: p.expires }] : [];
    });
  }
  /** Authoritative point lookup: absence from a limited pending page is not a decision. */
  pendingApprovalIds(ids: string[], now = new Date()): string[] {
    if (
      !Array.isArray(ids) ||
      ids.length > 200 ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id))
    )
      throw new Error('Invalid approval IDs.');
    if (!ids.length) return [];
    return (
      this.host.db
        .prepare(
          `SELECT id FROM approvals WHERE id IN (${ids.map(() => '?').join(',')}) AND decision IS NULL AND expires>?`,
        )
        .all(...ids, iso(now)) as { id: string }[]
    ).map((r) => r.id);
  }
  /**
   * F-249-T03 (owner 2026-12-23): cards held in quiet hours have the time they were given from `until`, when they are
   * sent; one that still has an hour then is not moved. The time is read from the request, so asking again adds none.
   * Two keep their own end: one a job's lease fixed, and one that moves a machine, here or on another base (its moment
   * passes).
   */
  hold(ids: string[], until: Date, now = new Date()): void {
    this.host.tx(() => {
      const read = this.host.db.prepare(
        `SELECT a.card,a.expires,e.created,json_extract(e.payload,'$.expires') AS first FROM approvals a
         JOIN actions x ON x.id=a.action_id
         JOIN events e ON e.sortie_id=x.sortie_id AND e.action_id=x.id AND e.kind='approval.requested'
         WHERE a.id=? AND a.decision IS NULL AND a.expires>?`,
      );
      for (const id of ids) {
        const row = read.get(id, iso(now)) as
          { card: string; expires: string; created: string; first: string } | undefined;
        if (!row) continue;
        const card = JSON.parse(row.card) as Card;
        const tool = card.tool === 'kaji.run' ? String(card.args.tool) : card.tool;
        const there = card.tool === 'kaji.run' ? (this.host.tools.get(tool)?.effect ?? 'physical') : card.effect;
        const time = Date.parse(row.first) - Date.parse(row.created);
        const keeps =
          card.fixedEnd ||
          there === 'physical' ||
          Date.parse(row.expires) >= until.getTime() + Math.min(time, 3_600_000);
        const expires = keeps ? row.expires : iso(until, time);
        this.host.db
          .prepare('UPDATE approvals SET expires=?,card=? WHERE id=?')
          .run(expires, JSON.stringify({ ...card, expires, heldUntil: iso(until) }), id);
      }
    });
  }
  /** Applied once: repeating a decision returns the first outcome. Expiry never approves. */
  decide(
    approvalId: string,
    decision: Decision,
    source: string,
    now = new Date(),
  ): { decision: string; grantId?: string } {
    if (
      !['approve', 'reject', 'edit'].includes(decision) ||
      typeof source !== 'string' ||
      !source ||
      source.length > 100
    )
      throw new Error('Invalid decision.');
    return this.host.tx(() => {
      const row = this.host.db
        .prepare(
          'SELECT a.*,x.sortie_id,x.tool,x.args FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=?',
        )
        .get(approvalId) as
        | { action_id: string; expires: string; decision: string | null; sortie_id: string; tool: string; args: string }
        | undefined;
      if (!row) throw new Error('No approval with that ID.');
      if (row.decision) {
        const grant = this.host.db.prepare('SELECT id FROM grants WHERE action_id=?').get(row.action_id) as
          { id: string } | undefined;
        return { decision: row.decision, ...(grant ? { grantId: grant.id } : {}) };
      }
      const final = row.expires <= iso(now) ? 'expired' : decision;
      if (final === 'approve' && this.host.secretLost(row.action_id))
        throw new Error('The secret hidden on this card is no longer known: ask for the action again.');
      this.host.db
        .prepare('UPDATE approvals SET decision=?,decided=?,source=? WHERE id=?')
        .run(final, iso(now), final === 'expired' ? 'ttl' : source, approvalId);
      if (final === 'expired')
        this.host.event(row.sortie_id, row.action_id, 'approval.expired', { approvalId, source: 'ttl' }, now);
      else this.host.event(row.sortie_id, row.action_id, `approval.${final}`, { approvalId, source }, now);
      return final === 'approve'
        ? {
            decision: final,
            grantId: this.host.issue(
              row.action_id,
              row.tool,
              this.host.argsOf(row.action_id, row.args),
              row.sortie_id,
              now,
            ),
          }
        : { decision: final };
    });
  }
  /**
   * B-536: takes back an approval whose action never ran: its unused grant is revoked and the card reads `decision`.
   * False, with nothing changed, when the action already ran or its grant was already revoked (`takenBack`: B-536-T02
   * revoked it, and the owner's Reject is still recorded).
   */
  withdraw(
    approvalId: string,
    decision: Exclude<Decision, 'approve'>,
    source: string,
    now = new Date(),
    takenBack = false,
  ): boolean {
    return this.host.tx(() => {
      const row = this.host.db
        .prepare(
          "SELECT a.action_id,x.sortie_id FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.id=? AND a.decision='approve'",
        )
        .get(approvalId) as { action_id: string; sortie_id: string } | undefined;
      if (!row) return false;
      const revoked = this.host.db
        .prepare(
          'UPDATE grants SET revoked=coalesce(revoked,?) WHERE action_id=? AND used IS NULL AND (revoked IS NULL OR ?)',
        )
        .run(iso(now), row.action_id, takenBack ? 1 : 0);
      if (!Number(revoked.changes)) return false;
      this.host.db
        .prepare('UPDATE approvals SET decision=?,decided=?,source=? WHERE id=?')
        .run(decision, iso(now), source, approvalId);
      this.host.event(row.sortie_id, row.action_id, `approval.${decision}`, { approvalId, source }, now);
      return true;
    });
  }
  /** B-536-T02: revokes the grant of an approved action that never ran; false when it ran or was already revoked. */
  revokeUnrun(actionId: string, now = new Date()): boolean {
    return (
      !this.waits(actionId) &&
      Number(
        this.host.db
          .prepare('UPDATE grants SET revoked=? WHERE action_id=? AND used IS NULL AND revoked IS NULL')
          .run(iso(now), actionId).changes,
      ) > 0
    );
  }
  /** Approvals that expired without the owner deciding, since a time (F-028): what the brief reports as not done. */
  expiredSince(since: string, limit = 20): { tool: string; sortieId: string; title: string; expired: string }[] {
    if (typeof since !== 'string' || !Number.isFinite(Date.parse(since))) throw new Error('Invalid time.');
    return this.host.db
      .prepare(
        `SELECT x.tool,x.sortie_id AS sortieId,s.title,a.decided AS expired FROM approvals a JOIN actions x ON x.id=a.action_id JOIN sorties s ON s.id=x.sortie_id
    WHERE a.decision='expired' AND a.decided>? ORDER BY a.decided LIMIT ?`,
      )
      .all(new Date(Date.parse(since)).toISOString(), Math.min(Math.max(1, limit), 50)) as {
      tool: string;
      sortieId: string;
      title: string;
      expired: string;
    }[];
  }
  /** Run on scheduler ticks: stand down approvals whose TTL passed. */
  expire(now = new Date()): number {
    return this.host.tx(() => {
      const due = this.host.db
        .prepare(
          'SELECT a.id,a.action_id,x.sortie_id FROM approvals a JOIN actions x ON x.id=a.action_id WHERE a.decision IS NULL AND a.expires<=?',
        )
        .all(iso(now)) as { id: string; action_id: string; sortie_id: string }[];
      for (const r of due) {
        this.host.db
          .prepare('UPDATE approvals SET decision=?,decided=?,source=? WHERE id=?')
          .run('expired', iso(now), 'ttl', r.id);
        this.host.event(r.sortie_id, r.action_id, 'approval.expired', { approvalId: r.id, source: 'ttl' }, now);
      }
      const questions = this.host.db
        .prepare(
          `SELECT e.sortie_id,e.sequence FROM events e JOIN sorties s ON s.id=e.sortie_id
    WHERE s.status='open' AND e.kind='misato.asked' AND json_extract(e.payload,'$.expires')<=?
    AND NOT EXISTS (SELECT 1 FROM events a WHERE a.sortie_id=e.sortie_id AND a.sequence>e.sequence AND a.kind IN ('misato.answered','misato.asked'))`,
        )
        .all(iso(now)) as { sortie_id: string; sequence: number }[];
      for (const q of questions) {
        this.host.db.prepare("UPDATE sorties SET status='failed',closed=? WHERE id=?").run(iso(now), q.sortie_id);
        this.host.event(q.sortie_id, null, 'misato.unanswered', { questionSequence: q.sequence }, now);
        this.host.event(
          q.sortie_id,
          null,
          'misato.reply',
          { text: 'No answer within 24 hours; this request is closed. Nothing was resumed.' },
          now,
        );
        this.host.event(q.sortie_id, null, 'sortie.failed', {}, now);
      }
      return due.length + questions.length;
    });
  }
  /** The executor's check, on every call: exact tool and arguments, unexpired, unrevoked, single use. */
  authorize(grantId: string, tool: string, args: Record<string, unknown>, now = new Date()): void {
    // The denial is committed as an event before the caller sees the error.
    const reason = this.host.tx(() => {
      const g = this.host.db
        .prepare('SELECT g.*,x.sortie_id FROM grants g JOIN actions x ON x.id=g.action_id WHERE g.id=?')
        .get(grantId) as
        | {
            action_id: string;
            tool: string;
            args_hash: string;
            expires: string;
            used: string | null;
            revoked: string | null;
            sortie_id: string;
          }
        | undefined;
      if (!g) return 'unknown grant';
      const denied = g.revoked
        ? 'revoked'
        : g.used || this.waits(g.action_id)
          ? 'already used'
          : g.expires <= iso(now)
            ? 'expired'
            : g.tool !== tool || g.args_hash !== argsHash(args)
              ? 'action differs from the reviewed one'
              : undefined;
      if (denied) {
        this.host.event(g.sortie_id, g.action_id, 'grant.denied', { reason: denied }, now);
        return denied;
      }
      this.host.db.prepare('UPDATE grants SET used=? WHERE id=?').run(iso(now), grantId);
      this.host.event(g.sortie_id, g.action_id, 'grant.used', {}, now);
      return undefined;
    });
    if (reason) throw new GrantDenied(reason);
  }
  /**
   * B-436-T03: approved actions that wait for others before they start. Their grant is unused until then, so the start
   * after a stop knows that they never ran; in this process nothing else uses it or takes it back (`waits`).
   */
  private readonly inLine = new Set<string>();
  waitInLine(actionId: string, ms: number, now = new Date()): void {
    this.host.db
      .prepare('UPDATE grants SET used=NULL,expires=? WHERE action_id=? AND revoked IS NULL')
      .run(iso(now, ms), actionId);
    this.inLine.add(actionId);
  }
  waits(actionId: string): boolean {
    return this.inLine.has(actionId);
  }
  sortiesInLine(): string[] {
    const sortie = this.host.db.prepare('SELECT sortie_id AS id FROM actions WHERE id=?');
    return [...this.inLine].map((id) => (sortie.get(id) as { id: string }).id);
  }
  /** It starts: its grant is used now. False when it or its sortie was stopped meanwhile. */
  leaveLine(actionId: string, now = new Date()): boolean {
    const starts =
      Number(
        this.host.db
          .prepare(
            `UPDATE grants SET used=? WHERE action_id=? AND used IS NULL AND revoked IS NULL
             AND EXISTS (SELECT 1 FROM actions x JOIN sorties s ON s.id=x.sortie_id WHERE x.id=grants.action_id AND s.status<>'revoked')`,
          )
          .run(iso(now), actionId).changes,
      ) > 0;
    if (starts) this.inLine.delete(actionId);
    return starts;
  }
  /** It will not start: its unused grant is revoked, so no later start of NERV runs it. */
  dropFromLine(actionId: string, now = new Date()): void {
    this.inLine.delete(actionId);
    if (!this.revokeUnrun(actionId, now)) return;
    // F-256-T76: the approval ends as withdrawn with its reason, never in silence (approvalEnd reads this event).
    const x = this.host.db.prepare('SELECT sortie_id FROM actions WHERE id=?').get(actionId) as
      { sortie_id: string } | undefined;
    if (x) this.host.event(x.sortie_id, actionId, 'grant.denied', { reason: DROPPED_FROM_LINE }, now);
  }
  /** Spear of Longinus: revoke grants, stand down approvals, close the sortie. Effects already executed are reported, never assumed undone. */
  spear(
    sortieId: string,
    reason: string,
    now = new Date(),
  ): { revoked: number; stoodDown: number; happened: Happened[] } {
    return this.host.tx(() => {
      const sortie = this.host.db.prepare('SELECT status FROM sorties WHERE id=?').get(sortieId) as
        { status: string } | undefined;
      if (!sortie) throw new Error('No sortie with that ID.');
      const revoked = Number(
        this.host.db
          .prepare(
            'UPDATE grants SET revoked=? WHERE revoked IS NULL AND used IS NULL AND action_id IN (SELECT id FROM actions WHERE sortie_id=?)',
          )
          .run(iso(now), sortieId).changes,
      );
      const stoodDown = Number(
        this.host.db
          .prepare(
            "UPDATE approvals SET decision='revoked',decided=?,source='spear' WHERE decision IS NULL AND action_id IN (SELECT id FROM actions WHERE sortie_id=?)",
          )
          .run(iso(now), sortieId).changes,
      );
      const happened = (
        this.host.db
          .prepare(
            'SELECT x.id AS actionId,x.tool FROM grants g JOIN actions x ON x.id=g.action_id WHERE x.sortie_id=? AND g.used IS NOT NULL ORDER BY g.used',
          )
          .all(sortieId) as { actionId: string; tool: string }[]
      ).map((h) => ({ ...h, inverse: this.host.tools.get(h.tool)?.inverse ?? null }));
      this.host.db
        .prepare("UPDATE sorties SET status='revoked',closed=? WHERE id=? AND status='open'")
        .run(iso(now), sortieId);
      this.host.event(
        sortieId,
        null,
        'spear',
        {
          reason: String(reason).slice(0, 500),
          revoked,
          stoodDown,
          happenedCount: happened.length,
          happened: happened.slice(0, MAX_SPEAR_HAPPENED),
        },
        now,
      );
      return { revoked, stoodDown, happened };
    });
  }
}
