/**
 * F-256-T13: the round after the project keepers' look: every finding gets its outcome (src/keeper-repair.ts), an answer
 * is held against its proof and read by a second model on this Mac, the solution itself is looked at once a day, and
 * Misato tells the owner once a day. With no finding nothing is asked of any model. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { localClock } from './brief.ts';
import { ownerLanguage, readConfig } from './config.ts';
import { secondReader, type Reader } from './keeper-answer.ts';
import { inClone, mainOf } from './keeper-clones.ts';
import { dayMessage, TELL_FROM_MINUTES } from './keeper-day.ts';
import { evidenceOf, ghLogs, type EvidenceAsk } from './keeper-evidence.ts';
import { KeeperRepairs, type Pending } from './keeper-repair.ts';
import { KeeperStore } from './keeper.ts';
import type { LiveIndexGraphView, WorkGraphNode } from './live-index.ts';
import type { Ask } from './model.ts';
import type { NoticeLevel } from './notice-level.ts';
import { repairsOff } from './repair-day.ts';
import type { RepairRead } from './repair-evidence.ts';
import { ghLater, type GhRun } from './released-prerequisites.ts';
import { LOOKED_FOR, SolutionLook, solutionReaders, type SolutionReaders } from './solution-look.ts';

const CLONES = join(homedir(), '.coordinator-index', 'clones');

export interface RoundDeps {
  /** The live index's steps and the projects of the solution; null when it does not answer. */
  graph(): Promise<{ nodes: readonly WorkGraphNode[]; projects: readonly string[] } | null>;
  /** What a proof holds on a project's main; null when it is not there; rejects when the project cannot be read. */
  proof(repo: string, proof: string): Promise<string | null>;
  read: Reader;
  /**
   * When it was merged; 'closed' without that; null while it is open; 'other' when it is not from the branch of the job
   * of `step`. Rejects when nobody can say.
   */
  merged(repo: string, pr: number, step: string): Promise<string | null>;
  /** What the job of a repair is told of its finding (src/keeper-evidence.ts). */
  evidence(ask: EvidenceAsk): Promise<RepairRead>;
  /** The repairs are switched off: nothing is read for them. */
  off?(): boolean;
  solution: SolutionReaders;
  tell(message: string, level: NoticeLevel): Promise<void>;
  timeZone(): string;
  language(): 'en' | 'it';
}

/** What the round could not read: none of it is a try. */
export interface RoundUnread {
  what: string;
  why: string;
  since: string;
}
/** GitHub is asked of one repair again after this. */
const ASK_AGAIN_MS = 5 * 60_000;
/** Repairs that NERV reads for in one round. */
const READ_AT_ONCE = 5;

const isOpen = (n: WorkGraphNode | undefined) => !!n && n.state !== 'done' && n.status.toLowerCase() !== 'implemented';
const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 200);

export class KeeperRound {
  readonly repairs: KeeperRepairs;
  private readonly solution: SolutionLook;
  private readonly deps: RoundDeps;
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync, deps: RoundDeps) {
    this.repairs = new KeeperRepairs(db, new KeeperStore(db));
    this.solution = new SolutionLook(db);
    this.db = db;
    db.exec(`CREATE TABLE IF NOT EXISTS keeper_days(day TEXT PRIMARY KEY);
   CREATE TABLE IF NOT EXISTS keeper_unread(what TEXT PRIMARY KEY,why TEXT NOT NULL,since TEXT NOT NULL);`);
    this.deps = deps;
  }

  /** What it could not read, each since when. */
  unread(): RoundUnread[] {
    return this.db.prepare('SELECT * FROM keeper_unread ORDER BY since,what').all() as unknown as RoundUnread[];
  }
  private readonly asked = new Map<string, number>();
  /** Whether GitHub may be asked again; when not, what it did not say last time is still not known. */
  private due(what: string, repair: string, now: Date): boolean {
    const last = this.asked.get(repair);
    if (last === undefined || now.getTime() - last >= ASK_AGAIN_MS) return !!this.asked.set(repair, now.getTime());
    const why = this.unread().find((u) => u.what === what)?.why;
    if (why) this.miss(what, why);
    return false;
  }
  private missed = new Map<string, string>();
  private miss(what: string, e: unknown): void {
    this.missed.set(what, typeof e === 'string' ? e : said(e));
  }
  /** What this round read again is said no more. */
  private keepMissed(now: Date): void {
    const { db, missed } = this;
    db.prepare('DELETE FROM keeper_unread WHERE what NOT IN (SELECT value FROM json_each(?))').run(
      JSON.stringify([...missed.keys()]),
    );
    for (const [what, why] of missed)
      db.prepare('INSERT INTO keeper_unread VALUES(?,?,?) ON CONFLICT(what) DO UPDATE SET why=excluded.why').run(
        what,
        why,
        now.toISOString(),
      );
  }

  async tick(now = new Date()): Promise<void> {
    this.missed = new Map();
    try {
      await this.round(now);
    } finally {
      this.keepMissed(now);
    }
    await this.tell(now);
  }

  private async round(now: Date): Promise<void> {
    const steps = this.repairs.steps();
    const nodes = steps.length ? await this.nodes() : null;
    // A project the index left out this time says nothing about its steps.
    const read = new Set(nodes?.map((n) => n.repo));
    const closed = steps.filter(
      (id) => read.has(id.slice(0, id.indexOf(':'))) && !isOpen(nodes!.find((n) => n.id === id)),
    );
    const unsure = new Set<number>();
    for (const r of this.repairs.unmerged()) {
      if (!this.due(`merged:${r.repo}`, `merged ${r.n} ${r.pr}`, now)) {
        unsure.add(r.n);
        continue;
      }
      try {
        this.repairs.mergeSeen(r.n, await this.deps.merged(r.repo, r.pr, r.step), now);
      } catch (e) {
        unsure.add(r.n);
        this.miss(`merged:${r.repo}`, e);
      }
    }
    for (const p of this.repairs.settle(now, new Set(closed), unsure)) await this.judge(p, now);
    for (const r of this.repairs.replacing()) this.repairs.replaced(r, now);
    if (!this.deps.off?.()) await this.readFor(now);
    await this.look(now);
  }

  /** The steps of the live index; null, and said, when it does not answer or gives none. */
  private async nodes(): Promise<readonly WorkGraphNode[] | null> {
    const nodes = (await this.deps.graph().catch(() => null))?.nodes;
    if (nodes?.length) return nodes;
    this.miss('live-index', 'the live index gave no steps');
    return null;
  }

  /** Reads what the next repairs are told; what cannot be read is said, and its repair waits. */
  private async readFor(now: Date): Promise<void> {
    for (const { repair, about } of this.repairs.wanting(now).slice(0, READ_AT_ONCE)) {
      const { repo, kind } = repair;
      if (!this.due(`evidence:${repo}`, `evidence ${repair.n} ${repair.attempt}`, now)) continue;
      const got = await this.deps
        .evidence({ repo, kind, subjects: about.map((o) => o.subject) })
        .catch((e: unknown): RepairRead => ({ unread: said(e) }));
      this.repairs.hand(repair, got, now);
      if ('unread' in got) this.miss(`evidence:${repo}`, got.unread);
    }
    // In a queue and not begun: a draft since, or the owner's now, is looked at before its job starts.
    for (const { repair, about } of this.repairs.waiting()) {
      const { repo, kind } = repair;
      if (!this.due(`evidence:${repo}`, `again ${repair.n} ${repair.attempt}`, now)) continue;
      const got = await this.deps.evidence({ repo, kind, subjects: about.map((o) => o.subject) }).catch(() => null);
      if (got) this.repairs.again(repair, got, now);
    }
    for (const r of this.repairs.tooLong()) this.miss(`evidence:${r.repo}`, 'the findings are too many for one job');
  }

  /** Holds an answer against its proof; one that cannot be judged now waits for the next round. */
  private async judge({ repair, answer, author, finding }: Pending, now: Date): Promise<void> {
    if (answer.outcome === 'owner') return;
    if (answer.outcome === 'step') {
      const nodes = await this.nodes();
      if (!nodes) return;
      const repo = answer.proof.slice(0, answer.proof.indexOf(':'));
      if (!nodes.some((n) => n.repo === repo))
        return this.miss('live-index', `the live index gave no steps of ${repo}`);
      if (isOpen(nodes.find((n) => n.id === answer.proof))) this.repairs.answer(repair, answer, { author }, now);
      else this.repairs.miss(repair, `It names a step that is not open: ${answer.proof}.`, now);
      return;
    }
    let shown: string | null;
    try {
      shown = await this.deps.proof(repair.repo, answer.proof);
    } catch (e) {
      return this.miss(`clone:${repair.repo}`, e);
    }
    if (shown === null) return this.repairs.miss(repair, `Its proof is not on main: ${answer.proof}.`, now);
    try {
      const about = { finding, author, why: answer.why, proof: answer.proof, shown };
      const { yes, model } = await secondReader(this.deps.read, about);
      if (yes) this.repairs.answer(repair, answer, { author, reader: model }, now);
      else this.repairs.miss(repair, 'A second model did not confirm that there is nothing to change.', now);
    } catch (e) {
      this.miss('second-reader', e);
    }
  }

  private async look(now: Date): Promise<void> {
    const day = (at: Date) => localClock(at, this.deps.timeZone()).date;
    const due = LOOKED_FOR.filter((k) => {
      const last = this.solution.looked(k);
      return (
        !last || (last.unread ? now.getTime() - Date.parse(last.at) >= 3_600_000 : day(new Date(last.at)) < day(now))
      );
    });
    for (const k of LOOKED_FOR) {
      // One that waits for its next hour is still not read.
      const last = this.solution.looked(k)?.unread;
      if (last && !due.includes(k)) this.miss(`solution:${k}`, last);
    }
    if (!due.length) return;
    // The keepers may not have looked at every project yet: the list is the live index's.
    const projects = (await this.deps.graph().catch(() => null))?.projects;
    if (!projects?.length) return this.miss('live-index', 'the live index named no projects');
    for (const kind of due) {
      const { repositories, settings } = this.deps.solution;
      // One kind that cannot be read is said, and the other is still looked at.
      const names = await (kind === 'repository' ? repositories(projects, now) : settings(projects)).catch(
        (e: unknown) => ({ unread: said(e) }),
      );
      this.solution.keep(kind, names, now);
      if ('unread' in names) this.miss(`solution:${kind}`, names.unread);
    }
  }

  private async tell(now: Date): Promise<void> {
    const { date, minutes } = localClock(now, this.deps.timeZone());
    if (minutes < TELL_FROM_MINUTES || this.db.prepare('SELECT 1 FROM keeper_days WHERE day=?').get(date)) return;
    const unowned = this.solution.found().filter((f) => !f.told);
    const message = dayMessage(this.repairs.untold(), unowned, date, this.deps.language());
    if (!message) return;
    // Marked only once it is delivered: a message that failed is sent again.
    await this.deps.tell(message.text, message.asks ? 'important' : 'info');
    this.db.prepare('INSERT INTO keeper_days VALUES(?)').run(date);
    this.repairs.told(message.rows, now);
    this.solution.told(unowned, now);
  }
}

/** A file of the project, with the line that shows it when the file is long. */
const PLACE = /^((?!.*\.\.)[\w@.][\w@ ./-]*?)(?::(\d{1,6}))?$/;
const LINES_AROUND = 30;
const COMMIT = /^[0-9a-f]{40}$/;

/** What a file or a commit of a project's main holds. */
export async function proofOnMain(clones: string, repo: string, proof: string): Promise<string | null> {
  const main = await mainOf(clones, repo);
  if (!main) throw new Error(`the live index's clone of ${repo} cannot be read`);
  const absent = () => null;
  if (COMMIT.test(proof))
    return inClone(clones, repo, 'merge-base', '--is-ancestor', proof, main)
      .then(() => inClone(clones, repo, 'show', '--stat', '--format=%H %cI%n%B', proof))
      .catch(absent);
  const [, path, line] = PLACE.exec(proof) ?? [];
  const text = path ? await inClone(clones, repo, 'show', `${main}:${path}`).catch(absent) : null;
  if (text === null || !line) return text;
  const lines = text.split('\n');
  const at = Number(line);
  return at >= 1 && at <= lines.length
    ? lines.slice(Math.max(0, at - LINES_AROUND), at + LINES_AROUND).join('\n')
    : null;
}

/** What GitHub says of the pull request of a repair, held against the branch of its job. */
export async function mergedOf(gh: GhRun, repo: string, pr: number, step: string): Promise<string | null> {
  const fields = 'state,mergedAt,headRefName,isCrossRepository';
  const said = JSON.parse(
    await gh(['pr', 'view', String(pr), '--repo', `voidbrain/${repo}`, '--json', fields]),
  ) as Record<string, unknown>;
  const { state, mergedAt, headRefName: branch } = said;
  if (typeof branch !== 'string') throw new Error('GitHub gave no branch');
  const own = `coding/${step.slice(step.indexOf(':') + 1).toLowerCase()}-`;
  if (said['isCrossRepository'] !== false || !branch.startsWith(own)) return 'other';
  if (state === 'OPEN') return null;
  if (state === 'CLOSED') return 'closed';
  if (state !== 'MERGED' || Number.isNaN(Date.parse(String(mergedAt)))) throw new Error('GitHub gave no state');
  return String(mergedAt);
}

/** The round of the running NERV. */
export function keeperRoundOf(
  db: DatabaseSync,
  nerv: {
    home?: string | undefined;
    liveIndexGraph(): Promise<LiveIndexGraphView>;
    scheduleSettings(): { timeZone: string };
    askModel(ask: Ask): ReturnType<Reader>;
    notice(message: string, way: { level: NoticeLevel }): Promise<void>;
  },
  { clones = CLONES, gh = ghLater }: { clones?: string; gh?: GhRun } = {},
): KeeperRound {
  const allowed = () => (nerv.home ? (readConfig(nerv.home).codingRepos ?? []) : []).map((r) => r.id);
  return new KeeperRound(db, {
    async graph() {
      const view = await nerv.liveIndexGraph();
      return view.state === 'ready' ? { nodes: view.graph.nodes, projects: view.graph.repos.map((r) => r.id) } : null;
    },
    proof: (repo, proof) => proofOnMain(clones, repo, proof),
    read: (ask) => nerv.askModel({ ...ask, privacy: 'local-only', route: 'local', think: false }),
    merged: (repo, pr, step) => mergedOf(gh, repo, pr, step),
    evidence: (ask) => evidenceOf(db, (args) => (args.includes('--log-failed') ? ghLogs(args) : gh(args)), ask),
    off: () => repairsOff(db, nerv.home ? readConfig(nerv.home) : {}),
    solution: solutionReaders(gh, allowed),
    tell: (message, level) => nerv.notice(message, { level }),
    timeZone: () => nerv.scheduleSettings().timeZone,
    language: () => ownerLanguage(nerv.home),
  });
}
