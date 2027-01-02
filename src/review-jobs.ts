/**
 * F-192-T04: the review jobs. Every few minutes NERV looks at the open pull requests of the owner's projects: each one
 * that changes more than records gets one review of its newest commit, by a fresh reader on another model than the one
 * that built it. NERV records the verdict, then writes it on the PR; a job's own PR is a draft until it is approved. A
 * reader that hangs, breaks or never starts leaves a review that is stuck, failed or late, and the owner is told; it is
 * never an approval. Plain TypeScript; the wiring is src/review-start.ts.
 */
import { randomUUID } from 'node:crypto';
import type { NoticeLevel } from './notice-level.ts';
import type { AgentUsage } from './coding-usage.ts';
import {
  REVIEW_DAY_TOKENS,
  REVIEW_LARGE_TOKENS,
  REVIEW_LIMIT_MS,
  REVIEW_RANK,
  REVIEW_RUN_TOKENS,
  REVIEW_TOTAL_TOKENS,
  reviewStand,
  type PrReviews,
  type ReviewFinding,
  type ReviewRow,
  type ReviewVerdict,
} from './pr-reviews.ts';
import { REVIEWS_AT_ONCE } from './at-work.ts';
import { waitsForOwner } from './owner-answer.ts';
import { JOB_BRANCH, MISFIT, waitsForJob } from './pr-roles.ts';
import type { GhRun } from './released-prerequisites.ts';
import {
  buildersOf,
  filesBetween,
  mergeBase,
  openReviewPrs,
  readerFor,
  ReviewReads,
  type ReviewPr,
} from './review-reads.ts';
import { partsOf, readInParts, short } from './review-parts.ts';
import { NOTHING_CHANGED, NoVerdict, type ReviewTask } from './review-run.ts';
import {
  budgetNotice,
  largeNotice,
  failedNotice,
  keptNotice,
  lateNotice,
  manyNotice,
  unreadNotice,
  verdictComment,
} from './review-words.ts';
import { rounds } from './watch-rounds.ts';

export const REVIEW_EVERY_MS = 5 * 60_000;
/** A commit with no check at all by now has none coming. */
const NO_CHECKS_MS = 15 * 60_000;

const PAUSE_MS = 2 * 60_000;
/** A subscription whose use cannot be read: no start for this long, then one reader at a time, this far apart. */
const UNREAD_WAIT_MS = 30 * 60_000;
const UNREAD_SLOW_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** How soon a reader at work ends once the owner switched the reviews off. */
const OFF_EVERY_MS = 10_000;

const OWNER = 'voidbrain';

export interface ReviewJobsDeps {
  reviews: PrReviews;
  gh: GhRun;
  /** `gh pr comment` with the text on its standard input. */
  comment(repo: string, pr: number, body: string): Promise<void>;
  repos(): readonly { id: string; localPath: string }[];
  /** The models of NERV's own runs of a job. */
  ranOn(jobId: string): (string | null)[];
  /** F-239-T11: the jobs that hold a place in the project; a draft that waits for one stays a draft. */
  running?(repo: string): readonly string[];
  read(
    repoPath: string,
    task: ReviewTask,
    o: { signal: AbortSignal; limitMs: number; tokens: number; onUse?: (tokens: number) => void },
  ): Promise<ReviewVerdict & { usage: readonly AgentUsage[] }>;
  /** Why no reader may start now: the subscription's window is used up, say. Null: one may. */
  held(now: Date): string | null;
  /** Whether the use of the subscription cannot be read now. Asked only when `held` has no reason. */
  unreadable?(now: Date): boolean;
  /** Why NERV reviews nothing at all: the owner switched it off, or another base works. It ends the readers at work too. */
  off?(): string | null;
  offEveryMs?: number;
  /** Why this pull request cannot be read now: somebody has it, or every place is taken. Null: it can. */
  room?(repo: string, pr: number, now: Date): string | null;
  /**
   * Why no look or reader may begin now, though those at work go on: GitHub's hourly limit is nearly used up. Null: one
   * may. Asked before each look and again before each start.
   */
  barred(): string | null | Promise<string | null>;
  notify(message: string, level: NoticeLevel): void;
  language(): 'en' | 'it';
  spent?(row: ReviewRow, usage: readonly AgentUsage[], outcome: 'done' | 'failed'): Promise<void>;
  now?(): Date;
  limitMs?: number;
  dayTokens?: number;
  /** The most one run may use. */
  runTokens?: number;
  /** The most one review may use in all. */
  totalTokens?: number;
}

/** Why a PR is not asked about yet; null when a reader may have it. */
export function notYet(pr: ReviewPr, now: Date): string | null {
  if (pr.fork) return 'it comes from another copy of the project';
  // What a bot opened never lands by itself: the owner decides on it, and his approval is the one it needs.
  if (pr.author !== OWNER) return 'not ours';
  if (pr.branch.startsWith('train/')) return 'a train: each of its pull requests has its own review';
  if (pr.draft && !JOB_BRANCH.test(pr.branch)) return 'a draft its author still works on';
  if (pr.conflict) return 'it conflicts with its base';
  if (pr.checks === 'failed') return 'a check is red';
  if (pr.checks === 'pending') return 'its checks still run';
  const age = now.getTime() - Date.parse(pr.commits.at(-1)?.at ?? '');
  return pr.checks === 'none' && !(age > NO_CHECKS_MS) ? 'no check has run yet' : null;
}

export class ReviewJobs {
  private readonly deps: ReviewJobsDeps;
  private readonly reads: ReviewReads;
  /** The readers at work, by review. */
  private readonly active = new Map<number, { stop: AbortController; done: Promise<void> }>();
  private readonly prs = new Map<string, ReviewPr>();
  private busy = false;
  private stopped = false;
  private offTimer?: NodeJS.Timeout;
  /** One round of starts at a time: each asks first, and what it is told holds for that one start. */
  private filling: Promise<void> = Promise.resolve();
  private fills = 0;
  /** After a run with no verdict none starts for a while, longer each time: what broke it may break the next one too. */
  private pause = { until: 0, runs: 0 };
  /** The tokens each reader at work used so far, by reader. */
  private readonly soFar = new Map<string, number>();
  /** Since when the use of the subscription cannot be read, whether the owner was told, and the last start in that state. */
  private unread: { since: number; told: boolean; last: number } | null = null;

  constructor(deps: ReviewJobsDeps) {
    this.deps = deps;
    this.reads = new ReviewReads(deps.gh);
  }

  private now = () => this.deps.now?.() ?? new Date();

  /** One look at every project, then as many readers as may start. */
  async tick(): Promise<void> {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      this.deps.reviews.looks(this.now());
      const barred = await this.barred();
      if (this.stopped) return;
      if (barred) {
        this.endOff();
        return this.deps.reviews.looked(barred, this.now());
      }
      this.recover();
      const unread: string[] = [];
      const prs: string[] = [];
      for (const { id } of this.deps.repos()) {
        try {
          prs.push(...(await this.look(id)));
        } catch (e) {
          // What was asked stays asked: the next look reads this project again.
          unread.push(id);
          if (!this.stopped) console.error(`Reviews: ${id} was not read (${short(e)}).`);
        }
        if (this.stopped) return;
      }
      const unwritten = await this.show();
      if (this.stopped) return;
      // Whole only when every project, every pull request and every verdict was: a part of it is no look.
      const why = [
        ...(unread.length ? [`these projects were not read: ${unread.join(', ')}`] : []),
        ...(prs.length ? [`these pull requests were not read: ${prs.join(', ')}`] : []),
        ...(unwritten.length ? [`these verdicts were not written: ${unwritten.join(', ')}`] : []),
      ];
      this.deps.reviews.looked(why.join(' · ') || null, this.now());
      this.tell();
      await this.fill();
    } finally {
      this.busy = false;
    }
  }

  /** The service stops: every reader ends, and its review waits for another try. */
  stop(): void {
    this.stopped = true;
    clearInterval(this.offTimer);
    for (const { stop } of this.active.values()) stop.abort();
  }

  /** Resolves when no reader is at work (tests wait on it). */
  async idle(): Promise<void> {
    while (this.active.size || this.fills) {
      await this.filling;
      await Promise.all([...this.active.values()].map((a) => a.done));
    }
  }

  /** A run that a stopped NERV left has no reader any more: its try counts, and its whole share of tokens. */
  private recover(): void {
    for (const { review, reader } of this.deps.reviews.runsOpen())
      if (!this.active.has(review))
        this.deps.reviews.broke(review, reader, 'NERV stopped while it was read', null, this.now());
  }

  /** What cannot be answered is a no. */
  private async barred(): Promise<string | null> {
    try {
      return this.deps.off?.() ?? (await this.deps.barred());
    } catch (e) {
      return `whether NERV may review now is not known (${short(e)})`;
    }
  }

  /** Why the readers at work must end; what cannot be answered now ends none. */
  private off(): string | null {
    try {
      return this.deps.off?.() ?? null;
    } catch {
      return null;
    }
  }
  private endOff(): void {
    const off = this.off();
    if (off) for (const { stop } of this.active.values()) stop.abort(off);
  }

  /** The reviews with no verdict of a project that nobody needs any more. */
  private giveUp(repo: string, needed: (row: ReviewRow) => boolean): void {
    const { reviews } = this.deps;
    for (const row of reviews.open()) {
      if (row.repo !== repo || (row.state !== 'waiting' && row.state !== 'running') || needed(row)) continue;
      reviews.gone(row.id);
      this.active.get(row.id)?.stop.abort();
    }
  }

  /** Reads a project, and returns its pull requests that could not be read. */
  private async look(repo: string): Promise<string[]> {
    const unread: string[] = [];
    const open = await openReviewPrs(this.deps.gh, repo);
    if (this.stopped) return unread;
    for (const key of this.prs.keys()) if (key.startsWith(`${repo}#`)) this.prs.delete(key);
    for (const pr of open) this.prs.set(`${repo}#${pr.pr}`, pr);
    this.giveUp(repo, (row) => {
      const pr = this.prs.get(`${repo}#${row.pr}`);
      return pr?.head === row.head && pr.base === row.base;
    });
    for (const pr of open) {
      if (notYet(pr, this.now())) continue;
      try {
        await this.ask(pr);
      } catch (e) {
        unread.push(`${repo}#${pr.pr}`);
        if (!this.stopped) console.error(`Reviews: ${repo}#${pr.pr} was not read (${short(e)}).`);
      }
      if (this.stopped) return unread;
    }
    return unread;
  }

  private async ask(pr: ReviewPr): Promise<void> {
    const { reviews } = this.deps;
    const kind = await this.reads.classOf(pr);
    if (this.stopped) return;
    if (kind === 'none') {
      // Nobody reads records alone: the draft of a job that changed no more is ready as it is.
      const ready = pr.draft && JOB_BRANCH.test(pr.branch) && !this.stays(pr);
      if (!ready || (await waitsForOwner(this.deps.gh, pr, await this.reads.filesOf(pr)))) return;
      // A job opens its draft as one: somebody who made it a draft again holds it.
      const events = `repos/voidbrain/${pr.repo}/issues/${pr.pr}/events?per_page=100`;
      const drafted = '.[] | select(.event == "convert_to_draft") | .id';
      if (!(await this.deps.gh(['api', '--paginate', events, '--jq', drafted])).trim()) await this.mark(pr, false);
      return;
    }
    const rows = reviews.of(pr.repo, pr.pr);
    if (await this.reads.approval(pr, kind, rows)) return; // only its base was merged in since
    if (this.stopped) return;
    const job = JOB_BRANCH.exec(pr.branch)?.[1];
    const builders = buildersOf(pr, job ? this.deps.ranOn(job) : []);
    const row = reviews.ask(
      { repo: pr.repo, pr: pr.pr, head: pr.head, base: pr.base, class: kind, builders },
      this.now(),
    );
    // New work on a job's PR that was approved: a draft again until it is read. One that was open before NERV reviewed
    // stays as it is: a lander may hold it.
    const before = rows.some((r) => r.state === 'approved');
    if (row.state === 'waiting' && before && job && !pr.draft && kind !== 'quick') {
      await this.mark(pr, true);
    }
  }

  /** What a job's pull request says of itself keeps it a draft, approved or not. */
  private stays(pr: ReviewPr): boolean {
    return pr.body.includes(MISFIT) || waitsForJob(pr.body, () => this.deps.running!(pr.repo));
  }

  private async mark(pr: ReviewPr, draft: boolean): Promise<void> {
    if (this.stopped) return;
    const undo = draft ? ['--undo'] : [];
    await this.deps.gh(['pr', 'ready', String(pr.pr), ...undo, '--repo', `voidbrain/${pr.repo}`]);
    pr.draft = draft;
  }

  /** Each verdict is written on its PR, once; those GitHub did not take are returned, and written at the next look. */
  private async show(): Promise<string[]> {
    const unwritten: string[] = [];
    for (const row of this.deps.reviews.open()) {
      if (row.state !== 'approved' && row.state !== 'changes') continue;
      try {
        await this.showOne(row);
      } catch (e) {
        unwritten.push(`${row.repo}#${row.pr}`);
        if (!this.stopped)
          console.error(`Reviews: the verdict on ${row.repo}#${row.pr} was not written (${short(e)}).`);
      }
      if (this.stopped) return unwritten;
    }
    return unwritten;
  }

  private async showOne(row: ReviewRow): Promise<void> {
    const { reviews } = this.deps;
    if (!row.posted) {
      await this.deps.comment(row.repo, row.pr, await verdictComment(row));
      if (this.stopped) return;
      reviews.mark(row.id, 'posted', this.now());
      const words = keptNotice(row, this.deps.language());
      if (words) this.deps.notify(words, row.state === 'changes' ? 'important' : 'info');
    }
    const pr = this.prs.get(`${row.repo}#${row.pr}`);
    const approved = row.state === 'approved';
    const newest = pr && (pr.head === row.head || (approved && (await this.reads.approval(pr, row.class, [row]))));
    // An approval of a model never stands in for the owner's answer: the PR stays a draft, and each look asks again.
    const owner = newest && approved ? await waitsForOwner(this.deps.gh, pr, await this.reads.filesOf(pr)) : null;
    if (this.stopped) return;
    reviews.notes(row.id, owner);
    const wanted = owner !== null || (!approved && row.class !== 'quick');
    // Ready on an approval of its newest commit, a draft again when changes are asked. A PR that is not a job's is its
    // author's to mark. One whose step's record does not fit stays a draft until it does, or a repair takes its place.
    const misfit = newest && JOB_BRANCH.test(pr.branch) && this.stays(pr);
    if (newest && JOB_BRANCH.test(pr.branch) && !misfit && pr.draft !== wanted) await this.mark(pr, wanted);
    // Until its text is corrected each look asks again.
    if (!this.stopped && !owner && !(misfit && approved)) reviews.mark(row.id, 'shown', this.now());
  }

  /** The owner hears once of each review that is late or failed, and of many at once in one message. */
  private tell(): void {
    const { reviews, notify } = this.deps;
    const language = this.deps.language();
    const rows = reviews
      .newest(500)
      .filter((r) => r.state !== 'gone')
      .sort((a, b) => a.id - b.id);
    for (const [what, words] of [
      ['late', lateNotice],
      ['failed', failedNotice],
    ] as const) {
      const due = rows.filter((r) => reviewStand(r, this.now()) === what && reviews.tells(r.id, what));
      if (due.length > 3) notify(manyNotice(what, due, language), 'important');
      else for (const row of due) notify(words(row, language), 'important');
    }
  }

  /** Starts readers while there is room, one round after the other. */
  private fill(): Promise<void> {
    this.fills++;
    this.filling = this.filling
      .then(() => this.startWaiting())
      .catch((e: unknown) => {
        if (!this.stopped) console.error(`Reviews: none was started (${short(e)}).`);
      })
      .finally(() => {
        this.fills--;
      });
    return this.filling;
  }

  /** The riskiest changes first, then the one that waits the longest. */
  private async startWaiting(): Promise<void> {
    if (this.stopped) return;
    this.tellDay();
    const { reviews } = this.deps;
    const order = { security: 0, design: 1, quick: 2 };
    const waiting = reviews
      .open()
      .filter((r) => r.state === 'waiting' && this.prs.get(`${r.repo}#${r.pr}`)?.head === r.head)
      .sort((a, b) => order[a.class] - order[b.class] || a.id - b.id);
    let barred: string | null = null;
    for (const row of waiting) {
      const reader = readerFor(row.class, row.builders);
      const path = this.deps.repos().find((r) => r.id === row.repo)?.localPath;
      let why = !reader
        ? `no model of the needed strength is left that did not build it (${row.builders.join(', ')})`
        : (barred ??
          this.held() ??
          (this.active.size >= REVIEWS_AT_ONCE
            ? 'other reviews run now'
            : path
              ? null
              : 'its project is not on this computer'));
      // Last, just before the start: the owner may have switched it off while others ran.
      if (!why) why = barred = await this.barred();
      // Nothing is awaited between this and the start, so no other worker comes in between.
      why ??= this.deps.room?.(row.repo, row.pr, this.now()) ?? null;
      if (this.stopped) return;
      if (why) {
        reviews.waits(row.id, why);
        continue;
      }
      this.start(row, reader!, path!);
    }
  }

  private held(): string | null {
    const now = this.now();
    if (now.getTime() < this.pause.until) return 'the last review broke off; NERV waits a little';
    return this.deps.held(now) ?? this.unreadable(now);
  }

  /** F-192-T21: with no reading of the subscription nothing starts for 30 minutes; then one at a time, slowly. */
  private unreadable(now: Date): string | null {
    let unreadable: boolean;
    try {
      unreadable = this.deps.unreadable?.(now) ?? false;
    } catch {
      unreadable = true; // what cannot be answered is a no
    }
    if (!unreadable) {
      this.unread = null;
      return null;
    }
    const at = now.getTime();
    const state = (this.unread ??= { since: at, told: false, last: 0 });
    if (at - state.since < UNREAD_WAIT_MS) return "the Claude subscription's use cannot be read; NERV waits a little";
    if (!state.told) {
      state.told = true;
      this.deps.notify(unreadNotice(this.deps.language()), 'important');
    }
    return this.active.size || at - state.last < UNREAD_SLOW_MS
      ? "the Claude subscription's use cannot be read; NERV goes on slowly"
      : null;
  }

  /** F-192-T19: more tokens in 24 hours than planned for a day stop no review; the owner is told, once in 24 hours. */
  private tellDay(): void {
    const { reviews } = this.deps;
    const now = this.now();
    const budget = this.deps.dayTokens ?? REVIEW_DAY_TOKENS;
    // What ended counts as used, what runs as what it used so far.
    const used = reviews.tokensSince(new Date(now.getTime() - DAY_MS), this.soFar);
    if (used <= budget || now.getTime() - reviews.toldBudget() < DAY_MS) return;
    this.deps.notify(budgetNotice(used, budget, this.deps.language(), reviews.large(now)), 'important');
    reviews.tellsBudget(now);
  }

  private share = () => this.deps.runTokens ?? REVIEW_RUN_TOKENS;

  private start(row: ReviewRow, on: { model: string; why: string }, path: string): void {
    const { reviews } = this.deps;
    const reader = randomUUID();
    if (!reviews.begins(row.id, { reader, ...on }, this.now(), this.share())) return;
    if (this.unread) this.unread.last = this.now().getTime();
    const stop = new AbortController();
    const done = this.run(row, reader, on.model, path, stop.signal)
      .catch((e: unknown) => {
        if (!this.stopped) console.error(`Reviews: ${row.repo}#${row.pr}: ${short(e)}`);
      })
      .finally(() => {
        this.active.delete(row.id);
        if (!this.active.size) {
          clearInterval(this.offTimer);
          this.offTimer = undefined;
        }
        void this.fill(); // the next one need not wait for the next look
      });
    this.active.set(row.id, { stop, done });
    this.offTimer ??= rounds('Reviews', () => this.endOff(), this.deps.offEveryMs ?? OFF_EVERY_MS).unref();
  }

  /**
   * F-192-T20: the reading of this PR before that was read whole, when its base did not move under it: the new reading
   * starts from its head. `known`: what a later one that was not read whole found.
   */
  private async earlier(row: ReviewRow, from: string): Promise<Pick<ReviewTask, 'since' | 'known'>> {
    const said = this.deps.reviews
      .of(row.repo, row.pr)
      .filter((r) => r.id < row.id && r.base === row.base && (r.state === 'approved' || r.state === 'changes'));
    const before = said.filter((r) => !r.partly).at(-1);
    const found = said
      .filter((r) => r.partly && r.id > (before?.id ?? 0))
      .flatMap((r) => r.findings.filter((f) => f.blocking));
    const since = await this.wholeBefore(row, from, before);
    return { ...(since ? { since } : {}), ...(found.length ? { known: found } : {}) };
  }

  private async wholeBefore(row: ReviewRow, from: string, before?: ReviewRow): Promise<ReviewTask['since']> {
    // What a lighter class read is read again once the change is of a stricter one.
    if (!before || REVIEW_RANK[before.class] < REVIEW_RANK[row.class]) return undefined;
    try {
      if ((await mergeBase(this.deps.gh, row.repo, row.base, before.head)) !== from) return undefined;
    } catch {
      return undefined; // what cannot be known is read whole
    }
    return { head: before.head, findings: before.findings };
  }

  private async run(row: ReviewRow, reader: string, model: string, path: string, signal: AbortSignal): Promise<void> {
    const { reviews } = this.deps;
    const limitMs = this.deps.limitMs ?? REVIEW_LIMIT_MS;
    let usage: readonly AgentUsage[] = [];
    let said = false;
    /** Why NERV reviews nothing any more, once it says so. */
    let off: string | null = null;
    let found: readonly ReviewFinding[] = [];
    try {
      const from = await mergeBase(this.deps.gh, row.repo, row.base, row.head);
      if (signal.aborted) throw new NoVerdict('NERV stopped it', 0);
      const pr = this.prs.get(`${row.repo}#${row.pr}`);
      const base: ReviewTask = {
        repo: row.repo,
        pr: row.pr,
        title: pr?.title ?? '',
        class: row.class,
        head: row.head,
        from,
        model,
      };
      const { since, known } = await this.earlier(row, from);
      const read = async (again: ReviewTask['since'], asked = known) => {
        const task = {
          ...base,
          ...(asked ? { known: asked } : {}),
          ...(again ? { from: again.head, since: again } : {}),
        };
        // A second reading is only the difference; a first one of a large change is read in parts, unless its list of
        // files is not whole: then one reader gets the whole diff, or gives no verdict.
        // The files of a second reading are those changed since the first: when it passes its share they are split in halves.
        const moved =
          pr && again && (await filesBetween(this.deps.gh, row.repo, again.head, row.head).catch(() => null));
        const files = pr && !again ? [...((await this.reads.wholeFilesOf(pr)) ?? [])].sort() : [];
        const parts = again ? null : partsOf(files);
        return readInParts(this.deps.read, this.share(), path, task, moved || files, parts, {
          signal,
          limitMs,
          total: { most: this.deps.totalTokens ?? REVIEW_TOTAL_TOKENS, used: reviews.usedSinceAsked(row.id) },
          onUse: (tokens) => void this.soFar.set(reader, tokens),
          before: reviews.of(row.repo, row.pr).find((r) => r.id === row.id)?.findings ?? [],
          onFound: (now) => this.stopped || reviews.finds(row.id, reader, now),
          onRead: () => this.stopped || reviews.reads(row.id, reader, this.now()),
        });
      };
      // A commit that changes nothing since the first reading has no difference to read: the change is planned and read
      // whole, in parts when it is large, and the reader is told what the first one asked for.
      const v = await read(since)
        .catch((e: unknown) => {
          if (since && e instanceof NoVerdict && e.message === NOTHING_CHANGED)
            return read(undefined, [...(known ?? []), ...since.findings.filter((f) => f.blocking)]);
          throw e;
        })
        .catch((e: unknown) => {
          if (e instanceof NoVerdict) found = e.found;
          throw e;
        });
      if (this.stopped) return;
      usage = v.usage;
      // Switched off, nothing is recorded or written, though it answered.
      off = this.off();
      if (off) throw new NoVerdict(off, v.tokens || null, usage);
      said = reviews.says(row.id, reader, v, this.now());
      if (!v.broken) this.pause = { until: 0, runs: 0 };
    } catch (e) {
      if (this.stopped) return; // the database may be closed; `recover` counts the try at the next start
      if (e instanceof NoVerdict) usage = e.usage;
      if (typeof signal.reason === 'string') off ??= signal.reason;
      if (!signal.aborted && !off) {
        const runs = this.pause.runs + 1;
        this.pause = { until: this.now().getTime() + Math.min(2 ** runs * PAUSE_MS, 60 * 60_000), runs };
      }
      // Another error than `NoVerdict` came before the reader began.
      const [tokens, last] = e instanceof NoVerdict ? [e.tokens, e.last] : [0, false];
      if (off) reviews.halted(row.id, reader, off, tokens, this.now());
      else reviews.broke(row.id, reader, short(e), tokens, this.now(), last, found);
    } finally {
      this.soFar.delete(reader);
    }
    const now = reviews.of(row.repo, row.pr).find((r) => r.id === row.id)!;
    await this.deps.spent?.(now, usage, said ? 'done' : 'failed');
    if (this.stopped) return;
    // One that failed says so by itself.
    if (now.state !== 'failed' && now.tokens > REVIEW_LARGE_TOKENS && reviews.tellsLarge(now.id))
      this.deps.notify(largeNotice(now, this.deps.language()), 'important');
    if (said) await this.showOne(now);
    else if (now.state === 'failed') this.tell();
  }
}
