import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { DASHBOARD_PARTS } from './dashboard-view.ts';

/** B-300-T02: the pages the feed compares when the revision moves (the doctor is never compared: docs/design). */
export interface DashboardPages {
  sorties(): unknown;
  approvals(): unknown;
  history(since: string): unknown;
  /** B-427: the last event of each open sortie: a new event on one moves this page and no other. */
  events(): unknown;
}
type Hashes = { sorties: string; approvals: string; history: string; trace: string };
interface Client {
  authorized: () => boolean;
  revision?: string;
  sent: number;
  /** The history page's `since`: a client that sends it hears only the parts whose page changed. */
  since?: string;
  hashes?: Hashes;
  /** F-267-T03: the update's status this client was last told of. */
  updater: string;
  /** F-185-T21: the queues' health this client was last told of. */
  queues: string;
}
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64');

/** Coalesced invalidations, not event replay: clients re-read bounded authenticated pages after connect/change. */
export class DashboardFeed {
  private readonly clients = new Map<ServerResponse, Client>();
  private timer?: NodeJS.Timeout;
  private busy = false;
  private readonly revision: () => Promise<string> | string;
  private readonly pages?: DashboardPages;
  private readonly updater: () => unknown;
  private readonly queues: () => unknown;
  constructor(
    revision: () => Promise<string> | string,
    pages?: DashboardPages,
    updater: () => unknown = () => null,
    queues: () => unknown = () => null,
  ) {
    this.revision = revision;
    this.pages = pages;
    this.updater = updater;
    this.queues = queues;
  }
  connect(res: ServerResponse, authorized: () => boolean, since?: string): boolean {
    if (this.clients.size >= 8) return false;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setTimeout(0);
    // B-669: nothing is written here. The first bytes say that the state to compare with is read, and the page reads
    // its own pages then: a change between the two is in one of them or in the next refresh.
    const queues = JSON.stringify(this.queues());
    this.clients.set(res, { authorized, sent: 0, updater: 'null', queues, ...(since === undefined ? {} : { since }) });
    res.once('close', () => {
      this.clients.delete(res);
      if (!this.clients.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    });
    if (!this.timer)
      this.timer = setInterval(() => {
        void this.tick();
      }, 500);
    void this.tick();
    return true;
  }
  private async tick(): Promise<void> {
    for (const [res, c] of this.clients)
      if (!c.authorized() || res.writableLength > 32768) {
        res.destroy();
        this.clients.delete(res);
      }
    if (!this.clients.size) return;
    // F-267-T03: a file, not the database: told before NERV stops for the update, however slow the pages below are.
    // F-185-T21: nor are the queues' states: they are the supervisor's last pass, in memory.
    const told = { updater: JSON.stringify(this.updater()), queues: JSON.stringify(this.queues()) };
    for (const [res, c] of this.clients)
      for (const what of ['updater', 'queues'] as const)
        // A new client hears it after its first refresh, which is its first byte (B-669).
        if (c.revision !== undefined && c[what] !== told[what]) {
          c[what] = told[what];
          res.write(`event: ${what}\ndata: {}\n\n`);
        }
    if (this.busy) return;
    this.busy = true;
    try {
      const revision = await this.revision();
      if (!/^\d+:\d+$/.test(revision)) throw new Error('Invalid dashboard revision.');
      // Review of #1795: a failed page read closes the narrowing streams only (they fall back to the poll); a client
      // that asked for no page reads (the old dashboard) keeps its stream and hears the change.
      const hashes = await this.hashes(revision).catch(() => {
        for (const [res, c] of this.clients)
          if (c.since !== undefined) {
            res.destroy();
            this.clients.delete(res);
          }
        return new Map<string, Hashes>();
      });
      for (const [res, c] of this.clients) {
        // Recheck after the asynchronous database read: an expiry/revocation must not receive another notification.
        if (!c.authorized()) {
          res.destroy();
          continue;
        }
        const changed = c.revision !== revision;
        c.revision = revision;
        const parts = changed ? this.parts(c, hashes) : undefined;
        if (parts) {
          c.sent = Date.now();
          if (!res.write(`event: refresh\ndata: ${parts}\n\n`)) res.destroy();
        } else if (Date.now() - c.sent >= 10000) {
          c.sent = Date.now();
          if (!res.write(': heartbeat\n\n')) res.destroy();
        }
      }
    } catch {
      for (const res of this.clients.keys()) res.destroy();
    } finally {
      this.busy = false;
    }
  }
  /** The page hashes for the clients that narrow and whose revision moved: each page read once, each `since` once. */
  private async hashes(revision: string): Promise<Map<string, Hashes>> {
    const since = new Set<string>();
    for (const c of this.clients.values()) if (c.since !== undefined && c.revision !== revision) since.add(c.since);
    const out = new Map<string, Hashes>();
    if (!this.pages || !since.size) return out;
    const sorties = hash(await this.pages.sorties()),
      approvals = hash(await this.pages.approvals()),
      trace = hash(await this.pages.events());
    for (const s of since) out.set(s, { sorties, approvals, trace, history: hash(await this.pages.history(s)) });
    return out;
  }
  /** What a refresh says: `{}` (every page) for a client that does not narrow, else the parts whose hash moved. */
  private parts(c: Client, hashes: Map<string, Hashes>): string | undefined {
    const now = c.since === undefined ? undefined : hashes.get(c.since);
    if (!now) return '{}';
    const before = c.hashes;
    c.hashes = now;
    const parts = before
      ? (['sorties', 'approvals', 'history', 'trace'] as const).filter((p) => before[p] !== now[p])
      : DASHBOARD_PARTS;
    return parts.length ? JSON.stringify({ parts }) : undefined;
  }
  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    for (const res of this.clients.keys()) res.destroy();
    this.clients.clear();
  }
}
