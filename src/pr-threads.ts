import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { PrNaming } from './coding-job.ts';
import { defaultGhAsync } from './coding-job-view.ts';
import { refusedForLimit } from './github-limit.ts';
import type { ReviewClass } from './review-class.ts';
import { PrReviews } from './pr-reviews.ts';
import { transaction } from './sqlite-transaction.ts';

/**
 * F-173-T03 (docs/decisions/threads.md, sections 1 and 3): a thread per subject, here a pull request. Its checks,
 * reviews and merge state arrive as `event` messages, one per change, from one `gh` poller inside NERV; the thread's
 * root carries the current state labels, and a wait on a PR state wakes on the event. Local only: nothing is mirrored.
 */
const SCHEMA = `
CREATE TABLE IF NOT EXISTS threads(
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL UNIQUE,
  labels TEXT NOT NULL DEFAULT '{}',
  created TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS thread_messages(
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES threads(id),
  kind TEXT NOT NULL CHECK(kind IN ('message','question','answer','event','decision')),
  author_kind TEXT NOT NULL,
  actor TEXT,
  body TEXT NOT NULL,
  created TEXT NOT NULL,
  answers TEXT,
  wait_until TEXT);
CREATE TABLE IF NOT EXISTS pr_review_classes(
  subject TEXT PRIMARY KEY,
  class TEXT NOT NULL CHECK(class IN ('none','quick','design','security')),
  set_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pr_namings(
  subject TEXT PRIMARY KEY,
  naming TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('not named','named','given up')),
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL,
  updated TEXT NOT NULL)`;

export type PrLabel =
  | 'checks pending'
  | 'checks failed'
  | 'checks passed'
  | 'changes requested'
  | 'approved'
  | 'conflict'
  | 'merged'
  | 'closed';

/** What `gh pr view --json state,mergeable,reviewDecision,statusCheckRollup` gives. */
export interface PrSnapshot {
  state: string;
  mergeable: string;
  reviewDecision: string;
  statusCheckRollup: { conclusion?: string; status?: string; state?: string }[];
}

export interface PrLabels {
  state: 'open' | 'merged' | 'closed';
  checks: 'pending' | 'failing' | 'passing' | 'none';
  review: 'approved' | 'changes requested' | 'none';
}

const FAILED = new Set(['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED', 'STARTUP_FAILURE']);

function rootLabels(pr: PrSnapshot): PrLabels {
  const checks = pr.statusCheckRollup ?? [];
  // A status context reports `state`; a check run reports `status` and, once completed, `conclusion`.
  const outcome = (c: PrSnapshot['statusCheckRollup'][number]) =>
    (c.conclusion || (c.status && c.status !== 'COMPLETED' ? 'PENDING' : '') || c.state || 'PENDING').toUpperCase();
  return {
    state: pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : 'open',
    checks: !checks.length
      ? 'none'
      : checks.some((c) => FAILED.has(outcome(c)))
        ? 'failing'
        : checks.some((c) => ['PENDING', 'EXPECTED', 'QUEUED', 'IN_PROGRESS'].includes(outcome(c)))
          ? 'pending'
          : 'passing',
    review:
      pr.reviewDecision === 'APPROVED'
        ? 'approved'
        : pr.reviewDecision === 'CHANGES_REQUESTED'
          ? 'changes requested'
          : 'none',
  };
}

/** The one state label an event carries, the most decisive first. */
export function prLabel(pr: PrSnapshot): PrLabel {
  const l = rootLabels(pr);
  if (l.state !== 'open') return l.state;
  if (pr.mergeable === 'CONFLICTING') return 'conflict';
  if (l.checks === 'failing') return 'checks failed';
  if (l.review === 'changes requested') return 'changes requested';
  if (l.checks === 'pending') return 'checks pending';
  return l.review === 'approved' ? 'approved' : 'checks passed';
}

const PR_URL = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/;

/** F-241-T03: the class stored with a PR of ours, read on another connection; undefined for a PR NERV did not open. */
export function storedReviewClass(db: DatabaseSync | null, repo: string, pr: number): ReviewClass | undefined {
  if (!db) return undefined;
  try {
    const row = db.prepare('SELECT class FROM pr_review_classes WHERE subject=?').get(`voidbrain/${repo}#${pr}`) as
      { class: ReviewClass } | undefined;
    return row?.class;
  } catch {
    // No PR thread was opened in this database yet: it has no such table.
    return undefined;
  }
}

export class PrThreads {
  private readonly db: DatabaseSync;
  /** F-192-T04: NERV's own reviews of the PRs. */
  readonly reviews: PrReviews;
  private readonly waiters = new Map<string, { labels: readonly string[]; resolve: (label: string) => void }[]>();
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(SCHEMA);
    this.reviews = new PrReviews(db);
  }

  /**
   * Opens (once) the thread of a PR by its GitHub URL; returns its subject, `owner/repo#N`. F-241-T01: the review class
   * set when NERV opened the PR is stored with it, once.
   */
  watch(url: string, reviewClass?: ReviewClass): string {
    const m = PR_URL.exec(url.trim());
    if (!m) throw new Error(`Not a GitHub pull request URL: ${url.slice(0, 200)}`);
    const subject = `${m[1]}#${m[2]}`;
    const now = new Date().toISOString();
    transaction(this.db, () => {
      this.db
        .prepare('INSERT OR IGNORE INTO threads(id, subject, created) VALUES(?, ?, ?)')
        .run(randomUUID(), subject, now);
      if (reviewClass)
        this.db
          .prepare('INSERT OR IGNORE INTO pr_review_classes(subject, class, set_at) VALUES(?, ?, ?)')
          .run(subject, reviewClass, now);
    });
    return subject;
  }

  /** F-241-T01: the review class stored when NERV opened the PR; undefined for a PR it did not open. */
  reviewClass(subject: string): ReviewClass | undefined {
    const row = this.db.prepare('SELECT class FROM pr_review_classes WHERE subject=?').get(subject) as
      { class: ReviewClass } | undefined;
    return row?.class;
  }

  /** The PR threads still open (not merged or closed), which the poller reads. */
  open(): string[] {
    return (
      this.db
        .prepare(
          "SELECT subject FROM threads WHERE subject LIKE '%#%' AND COALESCE(json_extract(labels,'$.state'),'open')='open' ORDER BY created",
        )
        .all() as { subject: string }[]
    ).map((r) => r.subject);
  }

  labels(subject: string): PrLabels | undefined {
    const row = this.db.prepare('SELECT labels FROM threads WHERE subject=?').get(subject) as
      { labels: string } | undefined;
    return row ? (JSON.parse(row.labels) as PrLabels) : undefined;
  }

  events(subject: string): { body: string; created: string }[] {
    return this.db
      .prepare(
        "SELECT m.body, m.created FROM thread_messages m JOIN threads t ON t.id=m.thread_id WHERE t.subject=? AND m.kind='event' ORDER BY m.rowid",
      )
      .all(subject) as { body: string; created: string }[];
  }

  private last(subject: string): string | undefined {
    return this.events(subject).at(-1)?.body;
  }

  /** Records what a poll saw; appends an event only when the label changed. Returns the new label, or undefined. */
  record(subject: string, pr: PrSnapshot): PrLabel | undefined {
    const label = prLabel(pr);
    const changed = transaction(this.db, () => {
      const thread = this.db.prepare('SELECT id FROM threads WHERE subject=?').get(subject) as
        { id: string } | undefined;
      if (!thread) throw new Error(`No thread for ${subject}.`);
      this.db.prepare('UPDATE threads SET labels=? WHERE id=?').run(JSON.stringify(rootLabels(pr)), thread.id);
      if (this.last(subject) === label) return false;
      this.db
        .prepare(
          "INSERT INTO thread_messages(id, thread_id, kind, author_kind, actor, body, created) VALUES(?, ?, 'event', 'nerv', ?, ?, ?)",
        )
        .run(
          randomUUID(),
          thread.id,
          JSON.stringify({ kind: 'nerv', onBehalfOf: 'owner' }),
          label,
          new Date().toISOString(),
        );
      return true;
    });
    if (!changed) return undefined;
    const waiting = this.waiters.get(subject) ?? [];
    const woken = waiting.filter((w) => w.labels.includes(label));
    this.waiters.set(
      subject,
      waiting.filter((w) => !woken.includes(w)),
    );
    for (const w of woken) w.resolve(label);
    return label;
  }

  /** Resolves with the label once the PR's newest event is one of `labels` (at once when it already is). */
  waitFor(subject: string, labels: readonly PrLabel[]): Promise<string> {
    const last = this.last(subject);
    if (last && labels.includes(last as PrLabel)) return Promise.resolve(last);
    return new Promise((resolve) => {
      this.waiters.set(subject, [...(this.waiters.get(subject) ?? []), { labels, resolve }]);
    });
  }

  waiting(now = Date.now()): boolean {
    return this.awaited(now).size > 0;
  }

  /** B-653: the PRs somebody waits for right now, a job on a state or a lander over HTTP. */
  awaited(now = Date.now()): Set<string> {
    return new Set([
      ...[...this.waiters].filter(([, w]) => w.length > 0).map(([subject]) => subject),
      ...[...this.leases].filter(([, until]) => until > now).map(([subject]) => subject),
    ]);
  }

  /** F-173-T07: until when a wait over HTTP (the lander's) has its PRs under watch. */
  private readonly leases = new Map<string, number>();

  private readonly leaseWakers: (() => void)[] = [];
  /** F-173-T07: called on each lease, so the poller sleeping its long interval comes back within the short one. */
  onLeased(wake: () => void): void {
    this.leaseWakers.push(wake);
  }

  /**
   * F-173-T07: a lander waits on these PRs for `ttlMs`: their threads exist, the poller stays on its short interval,
   * and the stamp changes whenever any of them gets an event.
   */
  leasePrs({ repo, prs, ttlMs }: { repo: string; prs: number[]; ttlMs: number }, now = Date.now()): string {
    const subjects = prs.map((n) => this.watch(`https://github.com/${repo}/pull/${n}`));
    for (const subject of subjects) this.leases.set(subject, now + ttlMs);
    for (const wake of this.leaseWakers) wake();
    return this.stamp(subjects);
  }

  /** The number of events on each subject's thread: it changes when one of them gets one. */
  private stamp(subjects: readonly string[]): string {
    return subjects
      .map(
        (s) =>
          (
            this.db
              .prepare(
                "SELECT COUNT(*) AS n FROM thread_messages m JOIN threads t ON t.id=m.thread_id WHERE t.subject=? AND m.kind='event'",
              )
              .get(s) as { n: number }
          ).n,
      )
      .join(',');
  }

  /** B-438-T02: NERV opened the PR but could not name it in its step's record; kept as `not named` for the poller. */
  notNamed(subject: string, naming: PrNaming, error: string): void {
    this.db
      .prepare(
        "INSERT INTO pr_namings(subject, naming, state, error, updated) VALUES(?, ?, 'not named', ?, ?) ON CONFLICT(subject) DO UPDATE SET naming=excluded.naming, state='not named', attempts=0, error=excluded.error, updated=excluded.updated",
      )
      .run(subject, JSON.stringify(naming), error, new Date().toISOString());
    for (const wake of this.namingWakers) wake();
  }

  private readonly namingWakers: (() => void)[] = [];
  /** B-438-T02: called each time a PR is kept `not named`, so the poller moves its next try to its short interval. */
  onNotNamed(wake: () => void): void {
    this.namingWakers.push(wake);
  }

  /** B-438-T02: the open PRs still `not named`, oldest first. */
  unnamed(): { subject: string; naming: PrNaming; attempts: number; error: string }[] {
    return (
      this.db
        .prepare(
          "SELECT n.subject, n.naming, n.attempts, n.error FROM pr_namings n JOIN threads t ON t.subject=n.subject WHERE n.state='not named' AND COALESCE(json_extract(t.labels,'$.state'),'open')='open' ORDER BY n.updated, n.subject",
        )
        .all() as { subject: string; naming: string; attempts: number; error: string }[]
    ).map((r) => ({ ...r, naming: JSON.parse(r.naming) as PrNaming }));
  }

  /**
   * B-438-T02: a retry's outcome: `named`, or one more failed try, `given up` when it may not be tried again
   * (`final`) or once `attempts` are spent.
   */
  namingTried(
    subject: string,
    outcome: { error?: string; final?: boolean; attempts: number },
  ): 'named' | 'not named' | 'given up' {
    const row = this.db.prepare('SELECT attempts FROM pr_namings WHERE subject=?').get(subject) as
      { attempts: number } | undefined;
    const attempts = (row?.attempts ?? 0) + 1;
    const state =
      outcome.error === undefined ? 'named' : outcome.final || attempts >= outcome.attempts ? 'given up' : 'not named';
    this.db
      .prepare('UPDATE pr_namings SET state=?, attempts=?, error=COALESCE(?, error), updated=? WHERE subject=?')
      .run(state, attempts, outcome.error ?? null, new Date().toISOString(), subject);
    return state;
  }
}

/**
 * B-438-T02: how the poller tries again to name a PR in its step's record (asynchronously, never holding the event
 * loop), which failures a later try may get through, and how it tells the owner it gave up (one notice per PR).
 */
export interface PrNamingRetry {
  name: (naming: PrNaming) => Promise<unknown>;
  transient: (message: string) => boolean;
  notify: (message: string) => void;
  /** Tries before it gives up; 5 by default. */
  attempts?: number;
}

/** B-653: what the poller knows of GitHub's hourly limit, and its clock. */
export interface PrPollerRoom {
  /** Whether GitHub's limit has room for the PRs nobody waits for. */
  spare?: () => Promise<boolean>;
  /** GitHub refused a read for its limit. */
  refused?: () => void;
  now?: () => number;
}

/** Every PR is read this often; the ones somebody waits for each minute. */
const ALL_MS = 600_000;

/** The one poller inside NERV: reads only open PRs that have a thread, with the owner's `gh` login. */
export class PrPoller {
  private readonly room: PrPollerRoom;
  /** B-653: when every open PR was read last. */
  private allAt = -Infinity;
  private readonly threads: PrThreads;
  private readonly gh: (args: string[]) => string | Promise<string>;
  private readonly naming?: PrNamingRetry;
  private timer?: ReturnType<typeof setTimeout>;
  /** B-438-T02: when the pending tick runs, so a new unnamed PR can bring it forward. */
  private dueAt = 0;
  /** B-436-T02: a tick still running; the next one is skipped. */
  private running = false;
  /** B-436-T02 review: stopped for good; a running tick schedules nothing after it. */
  private stopped = false;
  constructor(
    threads: PrThreads,
    gh: (args: string[]) => string | Promise<string> = (args) =>
      defaultGhAsync(args, process.cwd(), undefined, 'thread reader'),
    naming?: PrNamingRetry,
    room: PrPollerRoom = {},
  ) {
    this.room = room;
    this.threads = threads;
    this.gh = gh;
    threads.onLeased(() => this.wake());
    if (naming) {
      this.naming = naming;
      threads.onNotNamed(() => this.wake());
    }
  }

  /** Every 60 s while a wait is on a PR or a PR waits to be named (B-438-T02); every 10 minutes otherwise. */
  nextDelayMs(): number {
    return this.threads.waiting() || (this.naming && this.threads.unnamed().length) ? 60_000 : ALL_MS;
  }

  /** B-436-T02: `gh` runs as an asynchronous child process, so a poll never holds the nervous event loop. */
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.poll();
    } finally {
      this.running = false;
    }
  }

  /**
   * B-653: a wait on one PR once made every open PR of every project be read each minute, 45 of them, which used up
   * GitHub's hourly limit. Each minute now reads what somebody waits for; the others come along every ten minutes, and
   * only while the limit has room. A refusal for the limit ends the round: the next PR would be refused as well.
   */
  private async poll(): Promise<void> {
    if (this.naming) await this.retryNaming(this.naming);
    const now = (this.room.now ?? Date.now)();
    const awaited = this.threads.awaited(now);
    const open = this.threads.open();
    const due = now - this.allAt >= ALL_MS;
    const all = due && (!this.room.spare || (await this.room.spare()));
    if (this.stopped) return; // while the limit was asked: the store may be closed
    const others = all ? open.filter((s) => !awaited.has(s)) : [];
    for (const subject of [...open.filter((s) => awaited.has(s)), ...others]) {
      const [repo, number] = subject.split('#') as [string, string];
      try {
        const out = await this.gh([
          'pr',
          'view',
          number,
          '--repo',
          repo,
          '--json',
          'state,mergeable,reviewDecision,statusCheckRollup',
        ]);
        this.threads.record(subject, JSON.parse(out) as PrSnapshot);
      } catch (e) {
        console.error(`PR poll of ${subject} failed: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
        if (refusedForLimit(e)) return this.room.refused?.();
      }
    }
    if (all) this.allAt = now;
  }

  // B-438-T02: one more try for each open PR NERV could not name in its step's record.
  private async retryNaming(retry: PrNamingRetry): Promise<void> {
    for (const { subject, naming } of this.threads.unnamed()) {
      const pr = `PR #${subject.split('#')[1]}`;
      let error: string | undefined;
      try {
        await retry.name(naming);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      const state = this.threads.namingTried(subject, {
        attempts: retry.attempts ?? 5,
        ...(error === undefined ? {} : { error, final: !retry.transient(error) }),
      });
      if (state === 'given up')
        retry.notify(
          `${pr} is still not named in its step's record, and NERV stopped trying: ${error}. Name it by hand.`,
        );
    }
  }

  start(): void {
    if (!this.timer) this.schedule(this.nextDelayMs());
  }

  private schedule(delayMs: number): void {
    // B-436-T02 review: a tick that ends after stop() sets no new timer, so nothing polls a closed store.
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.dueAt = Date.now() + delayMs;
    this.timer = setTimeout(() => void this.tick().finally(() => this.schedule(this.nextDelayMs())), delayMs);
    this.timer.unref?.();
  }

  /**
   * B-438-T02: a PR was just kept `not named`: a started poller sleeping longer than its short interval tries within
   * it. A running tick needs nothing: the next one is set from nextDelayMs.
   */
  wake(): void {
    if (!this.timer || this.running || this.dueAt - Date.now() <= 60_000) return;
    this.schedule(60_000);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }
}
