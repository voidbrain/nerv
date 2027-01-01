/**
 * F-256-T13: the one outcome of each finding of the project keepers, with its date and a proof that code looks at again:
 * cleared by something that does it by itself, a repair in the coding queues, a step, declined, nothing, or the
 * owner's. "Repaired" is never an agent's word: the finding must be gone at a later look. A step must be open in the
 * live index, or its finding has no outcome any more. A repair is offered to the queues as a step of its own (K-001-T01),
 * so all their limits hold; one that failed twice stops and is shown. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import { redactOutput } from './coding-job-output.ts';
import { KeeperStore, type KeeperFinding, type StandingFinding } from './keeper.ts';
import { readAnswer, type Answer } from './keeper-answer.ts';
import type { FindingKind } from './keeper-duties.ts';
import type { Outcome, OutcomeRow, Repair } from './keeper-outcome.ts';
import { HARNESS, ROUTES } from './keeper-routes.ts';
import { repairNode, repairNote, repairOnCard } from './keeper-ticket.ts';
import type { WorkGraphNode } from './live-index.ts';
import { prNumber, REPAIR_STEP, REPAIRS_AT_ONCE } from './at-work.ts';
import { KeeperTries, NOT_ITS_FAULT } from './keeper-tries.ts';
import { letGo } from './repair-day.ts';
import { dependabotHas, RepairEvidence, type RepairRead } from './repair-evidence.ts';
import { promptHash } from './session-limit-resume.ts';
import { QueueStore } from './queue-store.ts';
import { transaction } from './sqlite-transaction.ts';

/** What came back from a repair that changed nothing, for the second reader or the live index to judge. */
export interface Pending {
  repair: Repair;
  answer: Answer;
  author: string;
  finding: string;
}

const HOUR = 3_600_000;
/** What NERV read for a repair is read again after this, and a repair that never had its chance waits as long. */
const AGAIN_MS = HOUR;
/** The findings of one repair, as its job is told them. */
const FINDINGS_MAX = 5_000;
const overLimit = (step: string) =>
  `${step}: its findings are too many (over ${FINDINGS_MAX} characters) to tell its job whole: nothing starts`;
/** An ended repair must be seen in a look within this: its pull request is read, tested and merged meanwhile. */
const SEEN_WITHIN_MS = 72 * HOUR;
/** What the harness repairs reaches the projects with its next version. */
const SEEN_FROM_HARNESS_MS = 7 * 24 * HOUR;
const KINDS = Object.keys(ROUTES) as FindingKind[];

/** Numbers move while the finding stays the same. */
const same = (what: string) => what.replace(/[0-9a-f]{7,40}|\d+/g, '#');
const idOf = (f: Pick<KeeperFinding, 'project' | 'kind' | 'subject'>) => JSON.stringify([f.project, f.kind, f.subject]);
const stepOf = (r: Pick<Repair, 'repo' | 'n' | 'attempt'>) =>
  `${r.repo}:K-${String(r.n).padStart(3, '0')}-T${String(r.attempt).padStart(2, '0')}`;

export class KeeperRepairs {
  private readonly db: DatabaseSync;
  private readonly found: KeeperStore;
  private readonly tries: KeeperTries;
  private readonly read: RepairEvidence;
  constructor(db: DatabaseSync, found: KeeperStore) {
    this.db = db;
    this.found = found;
    this.tries = new KeeperTries(db);
    this.read = new RepairEvidence(db);
    new QueueStore(db);
    db.exec(`CREATE TABLE IF NOT EXISTS keeper_outcomes(project TEXT NOT NULL,kind TEXT NOT NULL,subject TEXT NOT NULL,what TEXT NOT NULL,outcome TEXT NOT NULL,at TEXT NOT NULL,repair INTEGER,why TEXT,proof TEXT,author TEXT,reader TEXT,told TEXT,cleared TEXT,PRIMARY KEY(project,kind,subject));
   CREATE TABLE IF NOT EXISTS keeper_repairs(n INTEGER PRIMARY KEY,repo TEXT NOT NULL,key TEXT NOT NULL,kind TEXT NOT NULL,state TEXT NOT NULL,attempt INTEGER NOT NULL,misses INTEGER NOT NULL,at TEXT NOT NULL,ended TEXT,pr INTEGER,merged TEXT);`);
  }

  outcomes(): OutcomeRow[] {
    return this.db
      .prepare('SELECT * FROM keeper_outcomes ORDER BY at,project,kind,subject')
      .all() as unknown as OutcomeRow[];
  }
  repairs(): Repair[] {
    return this.db.prepare('SELECT * FROM keeper_repairs ORDER BY n').all() as unknown as Repair[];
  }
  /** The steps that stand as an outcome: each must be open, or its finding is without one again. */
  steps(): string[] {
    return [...new Set(this.live().flatMap((o) => (o.outcome === 'step' ? [o.proof!] : [])))];
  }
  private live = () => this.outcomes().filter((o) => !o.cleared);

  /**
   * Holds every outcome against what the keepers found last, and gives one to each finding that has none. `closed`: the
   * steps of `steps()` that are no longer open. `unsure`: repairs of which nobody knows now whether they are merged; what is
   * said of them waits. Returns the answers that somebody else must judge.
   */
  settle(now: Date, closed: ReadonlySet<string> = new Set(), unsure: ReadonlySet<number> = new Set()): Pending[] {
    return transaction(this.db, () => {
      const findings = this.found.standing();
      this.clear(findings, closed, unsure, now);
      const pending = this.progress(findings, unsure, now);
      this.decide(
        findings.filter((f) => !f.held),
        now,
      );
      return pending;
    });
  }

  private clear(
    findings: readonly StandingFinding[],
    closed: ReadonlySet<string>,
    unsure: ReadonlySet<number>,
    now: Date,
  ): void {
    const byId = new Map(findings.map((f) => [idOf(f), f]));
    for (const o of this.live()) {
      const f = byId.get(idOf(o));
      const drop = () =>
        this.db
          .prepare('DELETE FROM keeper_outcomes WHERE project=? AND kind=? AND subject=?')
          .run(o.project, o.kind, o.subject);
      if (!f) {
        // A finding goes only when a look read its duty and did not find it: that look is the proof.
        const look = this.found.readAt(o.project, o.kind);
        const r = o.outcome === 'repair' ? this.repairs().find((x) => x.n === o.repair) : undefined;
        if (!look) {
          // The project is no longer looked at; one that was not read this time is waited for.
          if (!this.found.lookedAt(o.project, o.kind)) drop();
          continue;
        }
        if (r && unsure.has(r.n)) continue;
        // Gone before its repair was merged: somebody else did it, and no repair is claimed. A job that
        // began was a try, also when it worked: what comes back in 14 days was not repaired.
        const outcome = r && !(r.state === 'ended' && r.merged && look > r.merged) ? 'by-itself' : o.outcome;
        if (r && this.begun(r)) this.tried(r, [o], now);
        this.db
          .prepare('UPDATE keeper_outcomes SET cleared=?,outcome=? WHERE project=? AND kind=? AND subject=?')
          .run(look, outcome, o.project, o.kind, o.subject);
      } else if (f.held) {
        // Somebody has it in hand: nothing is said of it until they let it go.
        continue;
      } else if (o.outcome === 'stopped') {
        // Its words move and it stays the same finding; its tries end it, and their age starts it again.
        if (!this.tries.spent(o, now)) drop();
      } else if (
        o.outcome === 'step' ? closed.has(o.proof!) : o.outcome !== 'repair' && same(f.what) !== same(o.what)
      ) {
        // A question about a pull request, or about work that is kept here, is asked once, whatever is said of it later.
        const kept = this.repairs().some((x) => x.n === o.repair && x.state === 'kept');
        if (o.outcome !== 'owner' || (o.kind !== 'idle-prs' && !kept)) drop();
      } else if (o.outcome === 'by-itself' && this.madeBy(f)?.current === false) drop();
      else if (o.outcome === 'by-itself' && now.getTime() - Date.parse(o.at) >= ROUTES[o.kind].byItself! * HOUR) {
        this.repair([f], now);
      } else if (o.what !== f.what)
        this.db
          .prepare('UPDATE keeper_outcomes SET what=? WHERE project=? AND kind=? AND subject=?')
          .run(f.what, o.project, o.kind, o.subject);
    }
    const wanted = new Set(this.live().map((o) => o.repair));
    for (const r of this.repairs())
      if ((r.state === 'open' || r.state === 'ended') && !wanted.has(r.n)) this.set(r, { state: 'over' });
  }

  private set(r: Repair, to: Partial<Repair>): void {
    const v = Object.assign(r, to);
    this.db
      .prepare('UPDATE keeper_repairs SET repo=?,state=?,attempt=?,misses=?,ended=?,pr=?,merged=? WHERE n=?')
      .run(v.repo, v.state, v.attempt, v.misses, v.ended, v.pr, v.merged, v.n);
  }

  /** The step's last place in a queue. */
  private queued = (r: Repair) =>
    this.db
      .prepare('SELECT state,pr,note,updated FROM queue_steps WHERE step=? ORDER BY rowid DESC LIMIT 1')
      .get(stepOf(r)) as { state: string; pr: number | null; note: string | null; updated: string } | undefined;
  private jobs = (r: Repair) =>
    this.db
      .prepare(
        'SELECT job_id AS id,step,state,cause,runner,model,reason,started,ended FROM queue_jobs WHERE step LIKE ? ORDER BY rowid',
      )
      .all(`${stepOf(r).slice(0, -2)}%`) as {
      state: string;
      cause: string | null;
      runner: string;
      model: string;
      reason: string | null;
      id: string;
      step: string;
      started: string;
      ended: string | null;
    }[];

  private failed = (r: Repair) =>
    this.jobs(r).filter((j) => j.state === 'failed' && !NOT_ITS_FAULT.includes(j.cause ?? ''));

  /** The jobs of its step now. */
  private own = (r: Repair) => this.jobs(r).filter((j) => j.step === stepOf(r));
  private begun = (r: Repair) => this.own(r).length > 0;
  /** Its jobs ended for causes that say nothing of the repair: signed out, a used-up limit, stopped. */
  private noChance = (r: Repair) => {
    const own = this.own(r);
    return (
      own.length > 0 &&
      own.every((j) => j.state === 'interrupted' || (j.state === 'failed' && NOT_ITS_FAULT.includes(j.cause ?? '')))
    );
  };

  /** Keeps a try of each finding: its failed jobs, or the step when no job failed. */
  private tried(r: Repair, about: readonly OutcomeRow[], now: Date): void {
    const failed = this.failed(r).filter((j) => j.step === stepOf(r));
    const tries = failed.length ? failed.map((j) => ({ ref: j.id, at: j.ended })) : [{ ref: stepOf(r), at: null }];
    this.tries.keep(about, tries, now);
  }

  private progress(findings: readonly StandingFinding[], unsure: ReadonlySet<number>, now: Date): Pending[] {
    const pending: Pending[] = [];
    for (const r of this.repairs()) {
      if (r.state === 'open') {
        const failed = this.failed(r).filter((j) => j.step === stepOf(r));
        if (failed.length) this.tried(r, this.about(r), now);
        // The owner's own stop is no interruption.
        const broke = this.own(r).filter((j) => j.state === 'interrupted' && j.cause !== 'cancelled');
        const refs = broke.map((j) => ({ ref: j.id, at: j.ended }));
        this.tries.keep(this.about(r), refs, now, true);
        if (this.halt(r, failed.at(-1)?.reason ?? 'It ended with nothing to show.', now)) continue;
        const s = this.queued(r);
        if (s?.state === 'done') this.set(r, { state: 'ended', ended: s.updated, pr: s.pr });
        else if (s?.state === 'skipped' && letGo(s.note)) this.set(r, { attempt: r.attempt + 1 });
        else if (s?.state === 'skipped') {
          const answer = readAnswer(s.note);
          // F-185-T48: skipped before a job of it ran, nobody tried it.
          if (!answer && (!this.begun(r) || this.noChance(r))) this.set(r, { attempt: r.attempt + 1 });
          else if (!answer) this.miss(r, `It changed nothing: ${s.note}`, now);
          else if (answer.outcome === 'owner') this.answer(r, answer, {}, now);
          else {
            const job = this.jobs(r).at(-1);
            const finding = this.about(r).map((o) => `${o.project}: ${o.what}`);
            pending.push({ repair: r, answer, author: job?.model ?? 'unknown', finding: finding.join('\n') });
          }
        }
      } else if (r.state === 'ended') {
        // Its pull request is still read, tested and merged: the lander and the readers say when that stands still.
        // It may be opened after its job ended: the queue's step names it then.
        if (!r.merged && (unsure.has(r.n) || (r.pr ?? this.queued(r)?.pr))) continue;
        const from = r.merged ?? r.ended!;
        const within = r.repo === HARNESS && r.key.startsWith('shared') ? SEEN_FROM_HARNESS_MS : SEEN_WITHIN_MS;
        if (now.getTime() - Date.parse(from) < within) continue;
        // Only what a look read since then, with nobody at it, shows that the work changed nothing.
        const free = new Set(findings.filter((f) => !f.held).map(idOf));
        const stands = this.about(r).some(
          (o) => free.has(idOf(o)) && (this.found.readAt(o.project, o.kind) ?? '') > from,
        );
        if (stands) this.miss(r, 'Its work is done and the finding is still there.', now);
      }
    }
    return pending;
  }

  /** Repairs whose job is done with a pull request that nobody knows to be merged yet; the queue's step names it. */
  unmerged(): (Repair & { pr: number; step: string })[] {
    return this.repairs().flatMap((r) => {
      const s = this.queued(r);
      if (r.merged || (r.state !== 'ended' && !(r.state === 'open' && s?.state === 'done'))) return [];
      const pr = s?.pr || r.pr;
      return pr ? [{ ...r, pr, step: stepOf(r) }] : [];
    });
  }
  /** What GitHub says of it: when it was merged, closed without that, not its own, or null while it is open. */
  mergeSeen(n: number, said: string | null, now: Date): void {
    const r = this.repairs().find((x) => x.n === n);
    if (!r) return;
    const s = this.queued(r);
    const pr = s?.pr || r.pr;
    if (r.state === 'open' && s?.state === 'done') this.set(r, { state: 'ended', ended: s.updated });
    const began = this.own(r)[0]?.started ?? r.at;
    if (said === null) this.set(r, { pr });
    else if (said === 'closed') this.miss(r, 'Its pull request was closed and not merged.', now);
    // What was merged before it began is somebody else's work.
    else if (said === 'other' || Date.parse(said) < Date.parse(began)) this.set(r, { pr: 0 });
    else this.set(r, { pr, merged: new Date(said).toISOString() });
  }

  /**
   * The repairs that wait for what NERV reads for them, the one read longest ago first: not in a queue, never read or
   * read more than an hour ago.
   */
  wanting(now: Date): { repair: Repair; about: OutcomeRow[] }[] {
    return this.repairs()
      .filter((r) => r.state === 'open' && ROUTES[r.kind].evidence && !this.queued(r))
      .flatMap((r) => {
        const have = this.evidence(r);
        if (have && have.text !== null && now.getTime() - Date.parse(have.at) < AGAIN_MS) return [];
        const about = this.about(r);
        return about.length ? [{ repair: r, about, at: have?.at ?? '' }] : [];
      })
      .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.repair.n - b.repair.n))
      .map(({ repair, about }) => ({ repair, about }));
  }
  /** Keeps what was read for a repair; a question is the owner's, and no job starts. */
  hand(r: Repair, said: RepairRead, now: Date): void {
    const without = ('without' in said && said.without) || [];
    if ('prs' in said && said.prs) this.read.askPrs(r.repo, said.prs, now);
    const fresh = this.read.ask(r.repo, without, now, 'owner' in said);
    if (!('owner' in said)) return this.read.keep(r.n, stepOf(r), said, now);
    this.answer(r, { outcome: 'owner', matter: 'risk', question: said.owner }, {}, now);
    if (without.length && !fresh) this.told(this.about(r), now);
  }
  private evidence = (r: Repair) => this.read.of(r.n, stepOf(r));

  /**
   * Repairs of a pull request that a queue has and whose job has not begun; B-651-T03: those that Dependabot may take over
   * also while their job runs.
   */
  waiting(): { repair: Repair; about: OutcomeRow[] }[] {
    return this.repairs()
      .filter((r) => r.state === 'open' && this.queued(r)?.state === 'open')
      .filter((r) => ROUTES[r.kind].bot || (ROUTES[r.kind].replaces && !this.begun(r)))
      .map((repair) => ({ repair, about: this.about(repair) }));
  }
  /** What was read of one of them now: only whether somebody has it in hand, or that it is the owner's, changes it. */
  again(r: Repair, said: RepairRead, now: Date): void {
    if (ROUTES[r.kind].bot) {
      // Its job was told of all its packages: one that Dependabot has by now ends it, and the rest gets a new step.
      if (!('prs' in said) || !said.prs) return;
      this.read.askPrs(r.repo, said.prs, now);
      const told = this.evidence(r)?.text ?? '';
      const taken = said.prs.filter((p) => told.includes(`Update ${p.name} to `));
      return this.read.hold(r.n, taken.length ? dependabotHas(taken) : null);
    }
    if ('owner' in said) this.hand(r, said, now);
    else if (!('unread' in said)) this.read.hold(r.n, 'held' in said ? said.held : null);
  }

  /** It can touch a weakness, by its kind or by what was read; so can one that nobody knows. */
  delicate(n: number): boolean {
    const r = this.repairs().find((x) => x.n === n);
    return !r || !!ROUTES[r.kind].delicate || !!this.read.of(n)?.delicate;
  }
  /** Its push was refused: the owner is asked once, its work stays, and no other job starts for it. */
  refused(n: number, question: string, now: Date): void {
    const r = this.repairs().find((x) => x.n === n);
    if (r?.state !== 'open' && r?.state !== 'ended') return;
    this.say(r, { outcome: 'owner', matter: 'risk', question: `${r.repo}: ${question}` }, {}, now);
    this.set(r, { state: 'kept' });
  }

  /** Repairs with more findings than a job can be told in full: they are not offered. */
  tooLong(): Repair[] {
    return this.repairs().filter((r) => r.state === 'open' && this.sayAll(r) === null);
  }
  private sayAll(r: Repair): string | null {
    const title = ROUTES[r.kind].title;
    const lines = this.about(r).map((o) => `- ${o.project}: ${redactOutput(title ?? o.what).replace(/\s+/g, ' ')}`);
    const said = lines.join('\n');
    return said.length > FINDINGS_MAX ? null : said;
  }

  /** Ended repairs whose pull request takes the place of the one that was found. */
  replacing(): Repair[] {
    return this.repairs().filter((r) => r.state === 'ended' && r.pr && r.merged && ROUTES[r.kind].replaces);
  }
  /** The new pull request is merged: only a person closes the old one. */
  replaced(r: Repair, now: Date): void {
    const [o] = this.about(r);
    if (!o) return;
    const question = `${o.project}: ${o.subject} is replaced by #${r.pr}. May ${o.subject} be closed?`;
    this.answer(r, { outcome: 'owner', matter: 'risk', question }, {}, now);
  }

  private about = (r: Repair) => this.live().filter((o) => o.repair === r.n);

  /** An answer that holds: the same for all the findings of the repair. `by`: who gave it and who confirmed it. */
  answer(r: Repair, a: Answer, by: { author?: string; reader?: string }, now: Date): void {
    if (this.begun(r)) this.tried(r, this.about(r), now);
    this.say(r, a, by, now);
    this.set(r, { state: 'over' });
  }
  private say(r: Repair, a: Answer, by: { author?: string; reader?: string }, now: Date): void {
    const [why, proof] =
      a.outcome === 'owner' ? [a.question, a.matter] : a.outcome === 'step' ? [null, a.proof] : [a.why, a.proof];
    this.db
      .prepare(
        'UPDATE keeper_outcomes SET outcome=?,at=?,why=?,proof=?,author=?,reader=?,told=NULL WHERE repair=? AND cleared IS NULL',
      )
      .run(a.outcome, now.toISOString(), why && redactOutput(why), proof, by.author ?? null, by.reader ?? null, r.n);
  }

  /** An attempt with nothing to show: tried again under a new step, unless its findings had their tries. */
  miss(r: Repair, why: string, now: Date): void {
    this.tried(r, this.about(r), now);
    if (this.halt(r, why, now)) return;
    this.set(r, { state: 'open', misses: r.misses + 1, attempt: r.attempt + 1, ended: null, pr: null, merged: null });
  }
  /** Stops each finding that had its tries; the repair ends with the last one. */
  private halt(r: Repair, why: string, now: Date): boolean {
    const about = this.about(r);
    const spent = about.filter((o) => this.tries.spent(o, now));
    for (const o of spent) this.stop(o, r.n, this.noChance(r) ? this.tries.spent(o, now) : why, null, now);
    if (!spent.length || spent.length < about.length) return false;
    this.set(r, { state: 'stopped' });
    return true;
  }
  private stop(
    o: Pick<OutcomeRow, 'project' | 'kind' | 'subject'>,
    repair: number | null,
    why: string | null,
    told: string | null,
    now: Date,
  ): void {
    this.db
      .prepare(
        "UPDATE keeper_outcomes SET outcome='stopped',at=?,why=?,told=?,repair=? WHERE project=? AND kind=? AND subject=?",
      )
      .run(now.toISOString(), why && redactOutput(why).slice(0, 300), told, repair, o.project, o.kind, o.subject);
  }

  private decide(findings: readonly KeeperFinding[], now: Date): void {
    const have = new Set(this.live().map(idOf));
    const fresh = findings.filter((f) => !have.has(idOf(f)));
    for (const f of fresh.filter((x) => ROUTES[x.kind].byItself)) this.put(f, 'by-itself', null, now);
    const rest = fresh.filter((x) => !ROUTES[x.kind].byItself && !this.ofRepair(x, now));
    const done = new Set<string>();
    for (const f of rest) {
      if (done.has(idOf(f))) continue;
      const alike = this.alike(f, rest);
      this.repair(alike, now);
      for (const x of alike) done.add(idOf(x));
    }
  }

  /** The repair whose job opened the pull request of a finding; `current`: it is what that repair has to show. */
  private madeBy(f: KeeperFinding): { r: Repair; current: boolean } | null {
    const pr = f.kind === 'idle-prs' ? prNumber(f.subject) : null;
    if (pr === null) return null;
    const row = this.db
      .prepare('SELECT step FROM queue_steps WHERE pr=? AND step LIKE ? ORDER BY rowid DESC LIMIT 1')
      .get(pr, `${f.project}:K-%`) as { step: string } | undefined;
    const r = row && this.repairs().find((x) => x.n === Number(REPAIR_STEP.exec(row.step)?.[1]));
    return r ? { r, current: stepOf(r) === row.step && (r.state === 'open' || r.state === 'ended') } : null;
  }

  /**
   * A repair's own pull request gets no repair of its own, which could go on for ever: when it does not land, that try
   * had nothing to show, and one that a later try left behind is a question for the owner.
   */
  private ofRepair(f: KeeperFinding, now: Date): boolean {
    const made = this.madeBy(f);
    if (!made) return false;
    if (made.current) {
      this.put(f, 'by-itself', null, now);
      if (made.r.state === 'ended') this.miss(made.r, f.what, now);
      return true;
    }
    this.put(f, 'owner', null, now);
    this.db
      .prepare("UPDATE keeper_outcomes SET why=?,proof='risk' WHERE project=? AND kind=? AND subject=?")
      .run(`${f.project}: ${f.subject} is a repair that did not land. May it be closed?`, f.project, f.kind, f.subject);
    return true;
  }

  /** The findings that one repair is for. */
  private alike(f: KeeperFinding, all: readonly KeeperFinding[]): KeeperFinding[] {
    const { shared, each } = ROUTES[f.kind];
    if (each) return [f];
    return all.filter((x) =>
      x.kind === f.kind && shared ? keyOf(x) === keyOf(f) : x.kind === f.kind && x.project === f.project,
    );
  }

  /** Puts findings under the live repair of their cause, or a new one; in two projects or more it is the harness's. */
  private repair(all: readonly KeeperFinding[], now: Date): void {
    const findings = all.filter((x) => !this.spent(x, now));
    const f = findings[0];
    if (!f) return;
    const { shared, repo } = ROUTES[f.kind];
    const key = keyOf(f);
    let r = this.repairs().find((x) => x.key === key && (x.state === 'open' || x.state === 'ended'));
    const projects = new Set([...findings, ...(r ? this.about(r) : [])].map((x) => x.project));
    const where = shared && projects.size > 1 ? HARNESS : (repo ?? f.project);
    if (r && shared && r.repo !== where && projects.size > 1) {
      // Nobody has begun: it moves. Begun in one project, the others wait for what comes of it.
      if (r.state === 'open' && !this.queued(r)) this.set(r, { repo: where });
    }
    if (!r) {
      const at = now.toISOString();
      const { lastInsertRowid } = this.db
        .prepare("INSERT INTO keeper_repairs(repo,key,kind,state,attempt,misses,at) VALUES(?,?,?,'open',1,0,?)")
        .run(where, key, f.kind, at);
      r = this.repairs().find((x) => x.n === Number(lastInsertRowid))!;
    }
    for (const x of findings) this.put(x, 'repair', r.n, now);
  }

  /** One that came back after its tries stays stopped, and is not told again. */
  private spent(f: KeeperFinding, now: Date): boolean {
    const why = this.tries.spent(f, now);
    if (!why) return false;
    const before = this.outcomes().find((o) => idOf(o) === idOf(f));
    const told = before?.outcome === 'stopped' ? before.told : null;
    this.put(f, 'stopped', before?.repair ?? null, now);
    this.stop(f, before?.repair ?? null, before?.why ?? why, told, now);
    return true;
  }

  private put(f: KeeperFinding, outcome: Outcome, repair: number | null, now: Date): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO keeper_outcomes(project,kind,subject,what,outcome,at,repair) VALUES(?,?,?,?,?,?,?)',
      )
      .run(f.project, f.kind, f.subject, f.what, outcome, now.toISOString(), repair);
  }

  /**
   * The repairs as steps of the queues, before all other work: at most `REPAIRS_AT_ONCE` and what the day has `room` for, one a project; a `spare` kind only inside `looks`, where few drafts stand. One that is over
   * while a queue still holds it reads as done, so that the queue lets it go.
   */
  nodes(
    repos: readonly string[],
    room = REPAIRS_AT_ONCE,
    now = new Date(),
    looks: { room: number; few: (repo: string) => boolean } = { room: 0, few: () => false },
  ): WorkGraphNode[] {
    const out: WorkGraphNode[] = [];
    const taken = new Set<string>();
    const held = (r: Repair) => this.queued(r)?.state === 'open';
    const live = this.repairs()
      .filter((r) => r.state === 'open' && repos.includes(r.repo))
      .map((r) => ({ r, held: held(r) }))
      .sort(
        (a, b) => Number(b.held) - Number(a.held) || KINDS.indexOf(a.r.kind) - KINDS.indexOf(b.r.kind) || a.r.n - b.r.n,
      );
    // One that a queue has and did not begin has its place of the day already.
    let spare = looks.room - live.filter((l) => l.held && ROUTES[l.r.kind].spare && !this.begun(l.r)).length;
    for (const { r, held } of live) {
      const idle = !held && !!ROUTES[r.kind].spare;
      if (idle && (spare <= 0 || !looks.few(r.repo))) continue;
      if (!held && (taken.has(r.repo) || taken.size >= Math.min(room, REPAIRS_AT_ONCE))) continue;
      // What was skipped or done waits here for its answer to be judged.
      if (!held && (this.queued(r) || !this.ready(r, now))) continue;
      taken.add(r.repo);
      if (idle) spare--;
      out.push(repairNode(stepOf(r), this.titleOf(r), false));
    }
    for (const r of this.repairs()) if (r.state !== 'open' && held(r)) out.push(repairNode(stepOf(r), '', true));
    return out;
  }

  private titleOf = (r: Repair) => ROUTES[r.kind].title ?? this.about(r)[0]?.what ?? '';

  /** A repair may be offered: nobody has its findings in hand, and all that its job must be told is there. */
  private ready(r: Repair, now: Date): boolean {
    const about = new Set(this.about(r).map(idOf));
    if (!this.found.standing().some((f) => !f.held && about.has(idOf(f)))) return false;
    if (this.sayAll(r) === null || (ROUTES[r.kind].evidence && !this.evidence(r)?.text)) return false;
    // The last one never had its chance: what kept it may still stand.
    const last = { ...r, attempt: r.attempt - 1 };
    const left = this.queued(last);
    const skipped = left?.state === 'skipped' && !this.begun(last) && !letGo(left.note);
    return !(skipped || this.noChance(last)) || now.getTime() - Date.parse(left?.updated ?? '') >= AGAIN_MS;
  }

  /** What the job of a repair is told beside its step's ID; undefined for any other step. */
  note(step: string, language: 'en' | 'it' = 'en'): string | undefined {
    const r = this.repairs().find((x) => stepOf(x) === step);
    if (!r) return undefined;
    // F-185-T49: findings that outgrew the limit while a queue holds the repair: its job is never told them empty.
    if (this.sayAll(r) === null) throw new Error(overLimit(step));
    const last = r.misses ? ' An earlier try left the finding standing: do it another way.' : '';
    const have = ROUTES[r.kind].evidence ? this.evidence(r) : undefined;
    const read = have?.text ? { text: have.text, mark: have.mark } : null;
    return repairNote(
      { found: this.sayAll(r) ?? '', read, brief: `${ROUTES[r.kind].brief}${last}`, delicate: this.delicate(r.n) },
      language,
    );
  }

  /** F-185-T48: a repair on the start card (`repairOnCard`); undefined for any other step. */
  onCard(step: string, language: 'en' | 'it'): ReturnType<typeof repairOnCard> | undefined {
    const r = this.repairs().find((x) => stepOf(x) === step);
    if (!r) return undefined;
    const { title, brief } = ROUTES[r.kind];
    // F-185-T49: the card names it, and the start refuses it (`note`), so no job starts with an empty "What was found".
    if (this.sayAll(r) === null)
      return { note: overLimit(step), told: promptHash(JSON.stringify([step, language, 'over'])) };
    const about = this.about(r).map((o) => ({ ...o, what: redactOutput(title ?? o.what), same: same(o.what) }));
    const read = this.evidence(r)?.text ?? '';
    return repairOnCard({ step, about, read, rest: [brief, r.misses > 0, this.delicate(r.n)] }, language);
  }

  /** What the owner has not been told: repaired, answered, stopped, and what is his. */
  untold(): OutcomeRow[] {
    const rows = this.outcomes().filter(
      (o) =>
        !o.told &&
        (o.cleared
          ? o.outcome === 'repair'
          : o.outcome === 'declined' || o.outcome === 'nothing' || o.outcome === 'stopped' || o.outcome === 'owner'),
    );
    return [...rows, ...this.read.asks()];
  }
  told(rows: readonly OutcomeRow[], now: Date): void {
    const mark = this.db.prepare('UPDATE keeper_outcomes SET told=? WHERE project=? AND kind=? AND subject=? AND at=?');
    for (const o of rows) mark.run(now.toISOString(), o.project, o.kind, o.subject, o.at);
    this.read.told(rows, now);
  }
}

const keyOf = (f: Pick<KeeperFinding, 'project' | 'kind' | 'subject' | 'what'>): string => {
  const { shared, each } = ROUTES[f.kind];
  if (shared) return `shared ${f.kind} ${f.subject} ${same(f.what)}`;
  return `${f.project} ${f.kind}${each ? ` ${f.subject}` : ''}`;
};
