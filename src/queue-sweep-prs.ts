/**
 * F-185-T39: the steps the closing sweep can close, from the batch NERV closed (F-185-T37) or a later sweep (B-482),
 * and the records-only PR that closes each. A step with one of its PRs is here once, so no second PR opens for it. The
 * service adds them; the nervous process, which opens the PR, writes what came of it. Plain TypeScript.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { SweepItem } from './queue-sweep.ts';
import type { SweepPrResult } from './sweep-pr.ts';
import { transaction } from './sqlite-transaction.ts';

/** At most this many steps in one PR; the rest go in the next. */
export const SWEEP_PR_STEPS = 25;
/** A push that has not answered for this long never will: only then is GitHub asked what became of it. */
const UNANSWERED_MS = 30 * 60_000;
/** How often a repository's PR is asked for, as the late sweep. */
const ASK_EVERY_MS = 30 * 60_000;

export interface SweepRow {
  /** repo:ID. */
  step: string;
  /** The merged PR that did the step. */
  pr: number;
}

/** The reasons `sweepProposal` gives a step closed on its merged PR; an owner's answer closes no step here. */
const ON_ITS_PR = 'PR #';
/** The notes NERV writes itself: its proposal, and what came of it before that. */
const OWN_NOTE = /^sweep(: nothing to close| proposal:|: #|: left open)/;
const BEFORE = ' · ';
/** A step's repository, letter for letter (LIKE takes _ for any letter, and A for a). */
const REPO = "substr(step, 1, instr(step, ':') - 1)";
const NOT_STOPPED = "queue NOT IN (SELECT queue FROM queue_controls WHERE control = 'stopped')";

export class SweepPrs {
  private readonly db: DatabaseSync;
  /** Made after the queue store's own tables, which it reads. */
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(
      'CREATE TABLE IF NOT EXISTS queue_sweep_prs(step TEXT NOT NULL, pr INTEGER NOT NULL, queue INTEGER NOT NULL, ' +
        "batch INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('waiting','opening','opened','left','closed')), branch TEXT, " +
        'approval TEXT, sweep_pr INTEGER, why TEXT, updated TEXT NOT NULL, PRIMARY KEY(step, pr))',
    );
  }

  /** The steps of a batch NERV just closed. */
  add(queue: number, batch: number, items: readonly SweepItem[], now: Date): void {
    const put = this.db.prepare(
      "INSERT OR IGNORE INTO queue_sweep_prs(step, pr, queue, batch, state, updated) VALUES(?, ?, ?, ?, 'waiting', ?)",
    );
    for (const i of items)
      if (i.verdict === 'close' && i.pr !== null && i.reason.startsWith(ON_ITS_PR))
        put.run(i.step, i.pr, queue, batch, now.toISOString());
  }

  /** The steps a late sweep found closeable after their batch had closed. */
  addLate(now: Date): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO queue_sweep_prs(step, pr, queue, batch, state, updated) ' +
          "SELECT l.step, l.pr, s.queue, s.batch, 'waiting', ? FROM queue_late_sweeps l " +
          "JOIN queue_steps s ON s.step = l.step AND s.pr = l.pr AND s.state = 'done' " +
          "WHERE l.verdict = 'close' AND l.reason LIKE ? ORDER BY s.queue, s.batch",
      )
      .run(now.toISOString(), `${ON_ITS_PR}%`);
  }

  /** The repositories with something to open, or a PR whose opening did not answer. */
  repos(): string[] {
    const rows = this.db
      .prepare(`SELECT step FROM queue_sweep_prs WHERE state = 'opening' OR (state = 'waiting' AND ${NOT_STOPPED})`)
      .all() as { step: string }[];
    return [...new Set(rows.map((r) => r.step.slice(0, r.step.indexOf(':'))))].sort();
  }

  /** The repository's next steps to close; a stopped queue's wait until it goes on. */
  waiting(repo: string): SweepRow[] {
    const rows = this.db
      .prepare(
        `SELECT step, pr FROM queue_sweep_prs WHERE state = 'waiting' AND ${REPO} = ? AND ${NOT_STOPPED} ` +
          'ORDER BY updated, step',
      )
      .all(repo) as unknown as SweepRow[];
    // One step once, whatever its number of PRs.
    return [...new Map(rows.map((r) => [r.step, { step: r.step, pr: r.pr }])).values()];
  }

  /** The PRs that were being opened and have not answered; `due` once that is too long ago to come still. */
  unanswered(repo: string, now: Date): { branch: string; approval: string; due: boolean }[] {
    const rows = this.db
      .prepare(
        "SELECT branch, approval, MAX(updated) AS at FROM queue_sweep_prs WHERE state = 'opening' AND ${REPO} = ? GROUP BY branch",
      )
      .all(repo) as { branch: string; approval: string; at: string }[];
    return rows.map(({ at, ...r }) => ({ ...r, due: now.getTime() - Date.parse(at) >= UNANSWERED_MS }));
  }

  /** Before the push: these steps are in this PR now. False, and nothing written, when one is no longer waiting. */
  opening(rows: readonly SweepRow[], branch: string, approval: string, now: Date): boolean {
    const free = new Map(
      rows.flatMap((r) => this.waiting(r.step.slice(0, r.step.indexOf(':')))).map((r) => [r.step, r.pr]),
    );
    if (!rows.every((r) => free.get(r.step) === r.pr)) return false;
    const put = this.db.prepare(
      "UPDATE queue_sweep_prs SET state = 'opening', branch = ?, approval = ?, updated = ? WHERE step = ? AND pr = ?",
    );
    for (const r of rows) put.run(branch, approval, now.toISOString(), r.step, r.pr);
    return true;
  }

  /** The PR is open: its batches' sweeps are done and name it. */
  opened(branch: string, pr: number, now: Date): void {
    transaction(this.db, () => {
      // The step's rows for its other PRs go with it.
      this.db
        .prepare(
          "UPDATE queue_sweep_prs SET state = 'closed', why = NULL, updated = ? WHERE state IN ('waiting', 'left') " +
            "AND step IN (SELECT step FROM queue_sweep_prs WHERE state = 'opening' AND branch = ?)",
        )
        .run(now.toISOString(), branch);
      this.end("state = 'opened', sweep_pr = ?", [pr], branch, now);
    });
  }

  /** The PR did not open: its steps wait again. */
  back(branch: string, now: Date): void {
    this.end("state = 'waiting', branch = NULL, approval = NULL", [], branch, now);
  }

  /** Steps already closed on main, by whatever PR: nothing is left to say of them. */
  closed(rows: readonly SweepRow[], now: Date): void {
    const put = this.db.prepare(
      "UPDATE queue_sweep_prs SET state = 'closed', updated = ? WHERE step = ? AND pr = ? AND state = 'waiting'",
    );
    for (const r of rows) put.run(now.toISOString(), r.step, r.pr);
  }

  /** These steps are for a person: why is said in their batch's sweep. */
  left(rows: readonly (SweepRow & { why: string })[], now: Date): void {
    const put = this.db.prepare(
      "UPDATE queue_sweep_prs SET state = 'left', why = ?, updated = ? WHERE step = ? AND pr = ?",
    );
    transaction(this.db, () => {
      for (const r of rows) put.run(r.why.slice(0, 200), now.toISOString(), r.step, r.pr);
      this.note(
        rows.map((r) => r.step),
        now,
      );
    });
  }

  private end(set: string, values: number[], branch: string, now: Date): void {
    transaction(this.db, () => {
      const steps = this.db
        .prepare("SELECT step FROM queue_sweep_prs WHERE state = 'opening' AND branch = ?")
        .all(branch) as { step: string }[];
      this.db
        .prepare(`UPDATE queue_sweep_prs SET ${set}, updated = ? WHERE state = 'opening' AND branch = ?`)
        .run(...values, now.toISOString(), branch);
      this.note(
        steps.map((s) => s.step),
        now,
      );
    });
  }

  /**
   * What came of the steps, before the note NERV wrote when it closed their batch. A sweep an agent wrote is left alone.
   */
  private note(steps: readonly string[], now: Date): void {
    const batches = new Map<string, { queue: number; batch: number }>();
    for (const step of steps)
      for (const b of this.db.prepare('SELECT queue, batch FROM queue_sweep_prs WHERE step = ?').all(step) as {
        queue: number;
        batch: number;
      }[])
        batches.set(`${b.queue}/${b.batch}`, b);
    for (const { queue, batch } of batches.values()) {
      const said = (
        this.db
          .prepare('SELECT sweep_note AS note FROM queue_closings WHERE queue = ? AND batch = ?')
          .get(queue, batch) as { note: string | null } | undefined
      )?.note;
      if (!said || !OWN_NOTE.test(said)) continue;
      const at = said.lastIndexOf(`${BEFORE}sweep`);
      const first = at >= 0 ? said.slice(at + BEFORE.length) : /^sweep: [#l]/.test(said) ? '' : said;
      const rows = this.db
        .prepare(
          'SELECT step, state, sweep_pr AS sweepPr, why FROM queue_sweep_prs WHERE queue = ? AND batch = ? ORDER BY step',
        )
        .all(queue, batch) as { step: string; state: string; sweepPr: number | null; why: string | null }[];
      const prs = [...new Set(rows.flatMap((r) => (r.state === 'opened' && r.sweepPr ? [r.sweepPr] : [])))];
      const left = rows.filter((r) => r.state === 'left');
      const parts = [
        ...prs.map(
          (pr) =>
            `#${pr} closes ${rows
              .filter((r) => r.sweepPr === pr)
              .map((r) => r.step)
              .join(', ')}`,
        ),
        ...(left.length ? [`left open: ${left.map((r) => `${r.step} (${r.why})`).join(', ')}`] : []),
      ];
      if (!parts.length) continue;
      const text = `sweep: ${parts.join('; ')}${first && BEFORE}${first}`.slice(0, 500);
      this.db
        .prepare(
          `UPDATE queue_closings SET sweep_note = ?, sweep_updated = ?${prs.length ? ", sweep = 'done'" : ''} WHERE queue = ? AND batch = ?`,
        )
        .run(text, now.toISOString(), queue, batch);
    }
  }
}

/** The service's side: which repositories have something to open, and when each was last asked for. */
export class SweepPrAsks extends SweepPrs {
  private readonly asked = new Map<string, { at: number; why?: string }>();

  /** Asks for each repository's PR, at most as often as the late sweep looks; nothing waits for the answer. */
  ask(open: (repo: string) => Promise<SweepPrResult>, now: Date, log?: (line: string) => void): void {
    this.addLate(now);
    for (const repo of this.repos()) {
      const last = this.asked.get(repo);
      if (last && now.getTime() - last.at < ASK_EVERY_MS) continue;
      const asked: { at: number; why?: string } = { ...last, at: now.getTime() };
      this.asked.set(repo, asked);
      open(repo).then(
        (r) => {
          const why = r.state === 'waits' ? r.why : undefined;
          if (r.state === 'opened') log?.(`Closing sweep of ${repo}: #${r.pr} closes ${r.steps.join(', ')}.`);
          else if (why && why !== asked.why) log?.(`Closing sweep of ${repo} waits: ${why}.`);
          asked.why = why;
        },
        (e: unknown) => console.error(`Closing sweep of ${repo}: no PR: ${e instanceof Error ? e.message : String(e)}`),
      );
    }
  }
}
