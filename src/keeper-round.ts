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
import { KeeperRepairs, type Pending } from './keeper-repair.ts';
import { KeeperStore } from './keeper.ts';
import type { LiveIndexGraphView, WorkGraphNode } from './live-index.ts';
import type { Ask } from './model.ts';
import type { NoticeLevel } from './notice-level.ts';
import { ghLater, type GhRun } from './released-prerequisites.ts';
import { LOOKED_FOR, SolutionLook, solutionReaders, type SolutionReaders } from './solution-look.ts';

const CLONES = join(homedir(), '.coordinator-index', 'clones');

export interface RoundDeps {
  /** The live index's steps and the projects of the solution; null when it does not answer. */
  graph(): Promise<{ nodes: readonly WorkGraphNode[]; projects: readonly string[] } | null>;
  /** What a proof holds on a project's main; null when it is not there; rejects when the project cannot be read. */
  proof(repo: string, proof: string): Promise<string | null>;
  read: Reader;
  merged(repo: string, pr: number): Promise<boolean>;
  solution: SolutionReaders;
  tell(message: string, level: NoticeLevel): Promise<void>;
  timeZone(): string;
  language(): 'en' | 'it';
}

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
    db.exec('CREATE TABLE IF NOT EXISTS keeper_days(day TEXT PRIMARY KEY)');
    this.deps = deps;
  }

  async tick(now = new Date()): Promise<void> {
    const steps = this.repairs.steps();
    const nodes = steps.length ? (await this.deps.graph().catch(() => null))?.nodes : null;
    // A project the index left out this time says nothing about its steps.
    const read = new Set(nodes?.map((n) => n.repo));
    const closed = steps.filter(
      (id) => read.has(id.slice(0, id.indexOf(':'))) && !isOpen(nodes!.find((n) => n.id === id)),
    );
    for (const p of this.repairs.settle(now, new Set(closed))) await this.judge(p, now);
    for (const r of this.repairs.replacing())
      if (await this.deps.merged(r.repo, r.pr!).catch(() => false)) this.repairs.replaced(r, now);
    await this.look(now);
    await this.tell(now);
  }

  /** Holds an answer against its proof; one that cannot be judged now waits for the next round. */
  private async judge({ repair, answer, author, finding }: Pending, now: Date): Promise<void> {
    try {
      if (answer.outcome === 'owner') return;
      if (answer.outcome === 'step') {
        const nodes = (await this.deps.graph())?.nodes;
        if (!nodes) return;
        if (isOpen(nodes.find((n) => n.id === answer.proof))) this.repairs.answer(repair, answer, { author }, now);
        else this.repairs.miss(repair, `It names a step that is not open: ${answer.proof}.`, now);
        return;
      }
      const shown = await this.deps.proof(repair.repo, answer.proof);
      if (shown === null) return this.repairs.miss(repair, `Its proof is not on main: ${answer.proof}.`, now);
      const { yes, model } = await secondReader(this.deps.read, {
        finding,
        author,
        why: answer.why,
        proof: answer.proof,
        shown,
      });
      if (yes) this.repairs.answer(repair, answer, { author, reader: model }, now);
      else this.repairs.miss(repair, 'A second model did not confirm that there is nothing to change.', now);
    } catch (e) {
      console.error(`Project keepers: an answer was not judged: ${said(e)}`);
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
    if (!due.length) return;
    // The keepers may not have looked at every project yet: the list is the live index's.
    const projects = (await this.deps.graph().catch(() => null))?.projects;
    if (!projects?.length) return;
    for (const kind of due) {
      const { repositories, settings } = this.deps.solution;
      this.solution.keep(kind, await (kind === 'repository' ? repositories(projects, now) : settings(projects)), now);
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
    merged: async (repo, pr) =>
      (
        await gh(['pr', 'view', String(pr), '--repo', `voidbrain/${repo}`, '--json', 'state', '--jq', '.state'])
      ).trim() === 'MERGED',
    solution: solutionReaders(gh, allowed),
    tell: (message, level) => nerv.notice(message, { level }),
    timeZone: () => nerv.scheduleSettings().timeZone,
    language: () => ownerLanguage(nerv.home),
  });
}
