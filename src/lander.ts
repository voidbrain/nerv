/**
 * F-191-T07: NERV's lander (docs/design/F-191-T02.md, build part 3). A `landings` table; one lander child per
 * repository running the installed Harness tool tools/merge-when-green.mjs with --expect (never in this process: the
 * tool's per-repository lock counts a holder whose command line lacks merge-when-green as stale); after every exit each
 * PR is read from GitHub, and every PR that did not land becomes an inbox notice naming the PR, the failed check and
 * its log link, and the coding job whose branch it is, if any (F-191-T12: a failed check or a conflict also proposes that
 * job's coding.followup_job card). A run that landed nothing is said
 * too. Restart puts running rows back to waiting; exit 9 is failed with a notice, never retried on its own. B-538-T02: a
 * PR is said once when it starts to wait and once when it lands or fails, held in quiet hours.
 */
import type { NoticeLevel } from './notice-level.ts';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gitCommandEnv, landerGitEnv } from './coding-job.ts';
import type { PrTarget } from './github-actions.ts';
import { killChild } from './kill-child.ts';
import { failedChecks, parsePrState, PR_VIEW_FIELDS, type PrState } from './pr-state.ts';

export type LandingMode = 'one' | 'train';
export type LandingState =
  'waiting' | 'running' | 'merged' | 'conflict' | 'failed' | 'new-head' | 'closed' | 'not-ready';

export interface LandingRow {
  id: number;
  repo: string;
  pr: number;
  head: string;
  mode: LandingMode;
  state: LandingState;
  exit_code: number | null;
  reason: string | null;
  requested: string;
  updated: string;
  /** B-538-T02: who asked; the owner is answered at once when the landing needs him. */
  /** 'auto': automatic landing (F-191-T11), which is allowed again just before it lands. */
  asked_by: 'owner' | 'queue' | 'auto';
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS landings(
  id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, pr INTEGER NOT NULL, head TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('one','train')), state TEXT NOT NULL, exit_code INTEGER, reason TEXT,
  requested TEXT NOT NULL, updated TEXT NOT NULL, asked_by TEXT NOT NULL DEFAULT 'queue')`;
/**
 * B-538-T02: what the owner was told. A PR has one wait row at most, until it lands or fails: `cause` is what he must do
 * about it (a leftover branch, a lander that cannot start), null when NERV tries again alone. `message` is null once
 * sent; {prs} and {count} in it stand for the PRs the row still names. A row with wait 0 is an end, deleted once sent.
 */
const NOTICES = `CREATE TABLE IF NOT EXISTS landing_notices(
  id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, prs TEXT NOT NULL, wait INTEGER NOT NULL, cause TEXT,
  level TEXT NOT NULL, message TEXT)`;

/** F-191-T23: the same exits in Italian, for the notices in the owner's language. */
const EXIT_IT: Record<number, string> = {
  0: 'ogni PR è integrata',
  1: 'GitHub non ha risposto',
  2: 'una PR è in conflitto con il ramo principale',
  3: 'un controllo è fallito',
  4: 'una PR è uscita dalla coda senza essere integrata',
  5: 'GitHub ha rifiutato di aggiornare una PR rimasta indietro',
  6: 'una PR è stata chiusa, messa in bozza o ha un nuovo commit',
  7: 'GitHub non segna come integrata una PR del treno',
  8: 'una PR è in conflitto con il treno',
  9: 'un ramo di treno di un altro giro è ancora su GitHub',
  10: 'un altro lander tiene questo repository',
  11: 'i suoi controlli hanno provato solo una parte dei test, e serve un giro completo in un treno',
  64: 'il lander è stato avviato male',
  124: 'il lander ha superato il suo tempo massimo',
  127: 'il lander non è partito',
  130: 'il lander è stato fermato',
  137: 'il lander è stato fermato',
  143: 'il lander è stato fermato',
};

/** The tool's exit code in words (merge-when-green.mjs header); a train's code describes the run, never each PR. */
export function exitWords(code: number | null, language: 'en' | 'it' = 'en'): string {
  if (language === 'it') return EXIT_IT[code ?? 137] ?? `il lander è finito con il codice ${code}`;
  const words: Record<number, string> = {
    0: 'every PR landed',
    1: 'GitHub did not answer',
    2: 'a PR conflicts with the default branch',
    3: 'a check failed',
    4: 'a PR left the merge queue without merging',
    5: 'GitHub refused to update a PR that is behind',
    6: 'a PR was closed, made a draft or got a new head',
    7: 'GitHub does not mark a member merged',
    8: 'a PR conflicts with the train',
    9: 'a train branch of another run is on the remote',
    10: 'another lander holds this repository',
    11: 'its checks ran only a selection of the tests, and it needs one full run in a train before it lands',
    64: 'the lander was started wrongly',
    124: 'the lander ran over its time limit',
    127: 'the lander could not start',
    130: 'the lander was stopped',
    137: 'the lander was stopped',
    143: 'the lander was stopped',
  };
  return code === null ? 'the lander was stopped' : (words[code] ?? `the lander ended with exit ${code}`);
}

/** A coding job's branch is coding/<jobId> (coding-job.ts): that job owns the PR. */
export function jobOfBranch(branch: string): string | null {
  const m = /^coding\/([A-Za-z0-9._-]{1,80})$/.exec(branch);
  return m ? m[1]! : null;
}

/** B-538: how the reason of a PR that did not land begins when its own checks were green: the landing sent it back. */
const NOT_LANDED_GREEN = 'still not landed with its own checks green';

/** B-538: the landing sent the PR back on this head (its train failed or conflicts, or no train could give a full run). */
export function sentBackOnHead(code: number | null | undefined, reason: string | null | undefined): boolean {
  return [3, 8, 11].includes(code ?? 0) && !!reason?.startsWith(NOT_LANDED_GREEN);
}

const askedByOwner = (rows: LandingRow[]): boolean => rows.some((r) => r.asked_by === 'owner');

/** A PR's row after the lander exited, read from GitHub: merged, closed, new head, conflict, failed or not ready. */
export function landingOutcome(
  pr: PrState,
  expectHead: string,
  checks: { name: string; url: string }[],
  lastLine: string,
): { state: LandingState; reason: string } {
  if (pr.state === 'merged') return { state: 'merged', reason: 'landed' };
  if (pr.state === 'closed') return { state: 'closed', reason: 'closed without merging' };
  if (pr.head !== expectHead)
    return { state: 'new-head', reason: `a new head (${pr.head.slice(0, 8)}) since the card` };
  if (pr.status === 'conflict') return { state: 'conflict', reason: 'conflicts with its base' };
  if (pr.status === 'failed')
    return {
      state: 'failed',
      reason: `check failed: ${checks.map((c) => (c.url ? `${c.name} (${c.url})` : c.name)).join(', ')}`,
    };
  const how = pr.checks === 'passed' ? NOT_LANDED_GREEN : 'still not landed';
  return { state: 'not-ready', reason: `${how}${lastLine ? `: ${lastLine}` : ''}` };
}

/** The inbox line for a PR that did not land: the coding job whose PR it is (or none), and why. */
export function landingNotice(row: { repo: string; pr: number; reason: string }, job: string | null): string {
  const whose = job ? `coding job ${job}` : 'no coding job owns it';
  return `Landing ${row.repo}#${row.pr} (${whose}) did not land: ${row.reason}.`;
}

/** F-191-T12: the fixed prompt of the follow-up card: fix or rerun the check, or merge the base; never rebase. */
export function followupPrompt(row: { repo: string; pr: number; reason: string }): string {
  return (
    `Pull request ${row.repo}#${row.pr} did not land: ${row.reason}. ` +
    'Fix the failed check or rerun it (its log link is in the reason), and for a conflict merge the base into the branch: ' +
    "never rebase or force-push, keep both sides' changes, run the checks."
  );
}

/** The run's own line: what landed, or that nothing did, and the exit in words. */
export function runNotice(repo: string, code: number | null, landed: number[], back: number[]): string {
  const words = `exit ${code ?? 'signal'}: ${exitWords(code)}`;
  if (!landed.length) return `Lander for ${repo} ended with nothing landed (${words}).`;
  const rest = back.length ? `; not landed: ${back.map((n) => `#${n}`).join(', ')}` : '';
  return `Lander for ${repo} landed ${landed.map((n) => `#${n}`).join(', ')}${rest} (${words}).`;
}

export interface LanderDeps {
  db: DatabaseSync;
  /** The checkout of a repository of the coding allowlist, where the tool builds its trains. */
  checkout(repo: string): string | undefined;
  notify(message: string, level: NoticeLevel): void;
  /** NERV's data folder, where the shared Git config that a lander goes by is kept (`landerGitEnv`). */
  dataDir?: string;
  /** B-538-T02: NERV's quiet hours now: a message is held, not dropped, and looked at again every `quietEveryMs`. */
  quiet?(): boolean;
  quietEveryMs?: number;
  /** `gh pr view --json` of a PR (tests pass a fake gh on PATH instead). */
  readPr?(repo: string, pr: number): unknown;
  /**
   * B-441-T18: a PR's newest review verdict and the head it names, read again just before it lands. Only an APPROVE
   * naming the row's head lets it land; anything else, a reader that throws included, keeps it out (fail closed).
   */
  readVerdict?(repo: string, pr: number): Promise<{ verdict: 'APPROVE' | 'CHANGES'; head: string | null } | null>;
  /**
   * F-191-T11: why a PR automatic landing asked for may not land any more, read again just before it lands (the switch,
   * its queue, its base), or null when it may; a reader that throws keeps it out.
   */
  autoRefusal?(repo: string, pr: number, head: string): Promise<string | null>;
  /**
   * F-191-T12: the owner's coding.followup_job card for the coding job whose PR did not land, with a fixed prompt. True
   * when the card was proposed; false (or a throw) leaves the notice as it was.
   */
  proposeFollowup?(jobId: string, prompt: string): boolean;
  tool?: string;
  every?: number;
  /** After exit 10 (another lander holds the repository), the next try. */
  retryMs?: number;
  /** The language of what `gaveUp` says (default English). */
  language?(): 'en' | 'it';
  /** F-191-T24: how often the verdicts of a running lander's PRs are read again (VERDICT_EVERY_MS). */
  verdictEveryMs?: number;
  /** How long one lander may run before it is stopped (LANDER_TIMEOUT_MS). */
  timeoutMs?: number;
  /** Tool folders added to its PATH (default: Homebrew and the user's bin folders). */
  toolDirs?: readonly string[];
}

/**
 * B-470: the environment with its PATH under the key `PATH` alone. A copied Windows environment names it `Path`, which
 * `gitCommandEnv` would not read.
 */
function withPathKey(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  const key = Object.keys(out).find((k) => k.toUpperCase() === 'PATH');
  const path = key === undefined ? undefined : out[key];
  for (const k of Object.keys(out)) if (k.toUpperCase() === 'PATH') delete out[k];
  if (path !== undefined) out.PATH = path;
  return out;
}

/** Whether a `gh` file is on the environment's PATH (on Windows also `gh` with a PATHEXT extension). */
function ghOnPath(env: NodeJS.ProcessEnv): boolean {
  const names =
    process.platform === 'win32'
      ? [
          'gh',
          ...(env.PATHEXT ?? '.EXE;.CMD;.BAT')
            .split(';')
            .filter(Boolean)
            .map((e) => `gh${e.toLowerCase()}`),
        ]
      : ['gh'];
  return (env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((d) => names.some((n) => statSync(join(d, n), { throwIfNoEntry: false })?.isFile()));
}

/** A lander waits for CI rounds and splits failing trains; past this it is stopped and its PRs said not landed. */
export const LANDER_TIMEOUT_MS = 6 * 60 * 60_000;

/** F-191-T24: a run may last hours, so its PRs' verdicts are read again this often. */
export const VERDICT_EVERY_MS = 30_000;
/** Reads of one PR's verdict that may fail in a row while its lander runs; the tool gives GitHub the same patience. */
const VERDICT_FAILURES = 10;
const UNREAD = 'the review verdict could not be read';

const INSTALLED_TOOL = fileURLToPath(new URL('../tools/merge-when-green.mjs', import.meta.url));

/** Off the service's event loop: gh runs as an async child. */
export async function ghPr(repo: string, pr: number): Promise<unknown> {
  const env = gitCommandEnv();
  delete env.GH_REPO;
  delete env.GH_HOST;
  const { stdout } = await promisify(execFile)(
    'gh',
    ['pr', 'view', String(pr), '--repo', `voidbrain/${repo}`, '--json', PR_VIEW_FIELDS],
    { encoding: 'utf8', env, timeout: 20_000 },
  );
  return JSON.parse(stdout) as unknown;
}

export class Lander {
  private readonly deps: LanderDeps;
  private readonly children = new Map<string, ChildProcess>();
  private readonly runs = new Map<string, Promise<void>>();
  /** Repositories whose waiting PRs' verdicts are being read again (B-441-T18). */
  private readonly checks = new Map<string, Promise<void>>();
  private quietTimer?: NodeJS.Timeout;
  private stopped = false;

  constructor(deps: LanderDeps) {
    this.deps = deps;
    deps.db.exec(SCHEMA);
    deps.db.exec(NOTICES);
    if (!deps.db.prepare("SELECT 1 FROM pragma_table_info('landings') WHERE name='asked_by'").get())
      deps.db.exec("ALTER TABLE landings ADD COLUMN asked_by TEXT NOT NULL DEFAULT 'queue'");
    // F-191-T23: 1 on a head the owner was told automatic landing gave up
    if (!deps.db.prepare("SELECT 1 FROM pragma_table_info('landings') WHERE name='gave_up'").get())
      deps.db.exec('ALTER TABLE landings ADD COLUMN gave_up INTEGER NOT NULL DEFAULT 0');
  }

  rows(): LandingRow[] {
    return this.deps.db.prepare('SELECT * FROM landings ORDER BY id').all() as unknown as LandingRow[];
  }

  /**
   * Land (one) or Add to train: a waiting row, and the repository's lander starts when none runs. B-538-T02: what comes
   * of the owner's own request is always said; the queue asks for the same PR again and again, so a wait is said once.
   */
  request(target: PrTarget, mode: LandingMode, by: LandingRow['asked_by'] = 'owner'): LandingRow {
    if (!this.deps.checkout(target.repo))
      throw new Error(`Repository "${target.repo}" is not in the owner's coding allowlist (config codingRepos).`);
    const open = this.deps.db
      .prepare("SELECT id FROM landings WHERE repo=? AND pr=? AND state IN ('waiting','running')")
      .get(target.repo, target.pr);
    if (open) throw new Error(`${target.repo}#${target.pr} is already waiting to land.`);
    if (by === 'owner') this.endWaits(target.repo, (pr) => pr === target.pr);
    const now = new Date().toISOString();
    const { lastInsertRowid } = this.deps.db
      .prepare(
        "INSERT INTO landings(repo,pr,head,mode,state,requested,updated,asked_by) VALUES(?,?,?,?,'waiting',?,?,?)",
      )
      .run(target.repo, target.pr, target.head, mode, now, now, by);
    // on the next turn, so the PRs added together join one train
    setImmediate(() => this.kick(target.repo));
    return this.deps.db.prepare('SELECT * FROM landings WHERE id=?').get(lastInsertRowid) as unknown as LandingRow;
  }

  /** At service start: rows a stopped lander left running wait again, and every repository with waiting rows runs. */
  resume(): void {
    this.deps.db
      .prepare("UPDATE landings SET state='waiting', updated=? WHERE state='running'")
      .run(new Date().toISOString());
    for (const { repo } of this.deps.db.prepare("SELECT DISTINCT repo FROM landings WHERE state='waiting'").all() as {
      repo: string;
    }[])
      this.kick(repo);
    this.sendNotices();
  }

  private waits(repo: string): { id: number; prs: number[]; cause: string | null }[] {
    const rows = this.deps.db.prepare('SELECT id, prs, cause FROM landing_notices WHERE repo=? AND wait=1').all(repo);
    return (rows as { id: number; prs: string; cause: string | null }[]).map((w) => ({
      ...w,
      prs: JSON.parse(w.prs) as number[],
    }));
  }

  /** These PRs' waits are over or replaced: a message about them that was not sent yet names them no more. */
  private endWaits(repo: string, over: (pr: number) => boolean): void {
    const db = this.deps.db;
    for (const w of this.waits(repo)) {
      const left = w.prs.filter((pr) => !over(pr));
      if (left.length) db.prepare('UPDATE landing_notices SET prs=? WHERE id=?').run(JSON.stringify(left), w.id);
      else db.prepare('DELETE FROM landing_notices WHERE id=?').run(w.id);
    }
  }

  /** B-538-T02: the repository's open PRs as the queue just read them: one merged or closed outside NERV waits no more. */
  openPrs(repo: string, open: readonly number[]): void {
    this.endWaits(repo, (pr) => !open.includes(pr));
  }

  /**
   * F-191-T23: automatic landing does not ask for this head again, and only Land brings it back: said once per head.
   * `tries` is null when one landing sent it back.
   */
  gaveUp(target: PrTarget, tries: number | null, code: number | null): void {
    const { repo, pr, head } = target;
    const db = this.deps.db;
    if (db.prepare('SELECT 1 FROM landings WHERE repo=? AND pr=? AND head=? AND gave_up=1').get(repo, pr, head)) return;
    db.prepare('UPDATE landings SET gave_up=1 WHERE repo=? AND pr=? AND head=?').run(repo, pr, head);
    const language = this.deps.language?.() ?? 'en';
    const words = exitWords(code, language);
    const message =
      language === 'it'
        ? `NERV non prova più a integrare ${repo}#${pr} da solo: ${tries === null ? 'il tentativo lo ha rimandato indietro' : `${tries} tentativi non riusciti`} (${words}). Premi Integra per riprovare.`
        : `NERV no longer tries to land ${repo}#${pr} by itself: ${tries === null ? 'its landing sent it back' : `${tries} tries did not land it`} (${words}). Press Land to try again.`;
    this.endWaits(repo, (n) => n === pr);
    this.addNotice(repo, [pr], 1, `gave up on ${head}`, false, 'important', message);
  }

  /** How the PRs ended: said always, and their waits are over. */
  private sayEnd(repo: string, prs: number[], asked: boolean, message: string): void {
    this.endWaits(repo, (pr) => prs.includes(pr));
    this.addNotice(repo, prs, 0, null, asked, 'info', message);
  }

  /**
   * The PRs wait: said once, and again only when what the owner must do about it (`cause`) is new. A landing he asked for
   * that NERV does not try again is always said: only the queue asks for its PRs again.
   */
  private sayWait(repo: string, rows: LandingRow[], cause: string | null, message: string, level?: NoticeLevel): void {
    const retries = level === 'debug'; // NERV tries again alone: nothing for the owner to do
    const waits = this.waits(repo);
    const about = rows.filter((r) => {
      const w = waits.find((x) => x.prs.includes(r.pr));
      return !w || (!retries && askedByOwner([r])) || (cause !== null && w.cause !== cause);
    });
    if (!about.length) return;
    const prs = about.map((r) => r.pr);
    this.endWaits(repo, (pr) => prs.includes(pr));
    this.addNotice(
      repo,
      prs,
      1,
      cause,
      !retries && askedByOwner(about),
      level ?? (cause === null ? 'info' : 'important'),
      message,
    );
  }

  /**
   * `asked`: the owner asked for this landing and it was refused, failed or needs him: important, and sent at once also in
   * quiet hours. One that landed is info and held, as his approved list says (docs/design/telegram-notice-levels.md).
   */
  private addNotice(
    repo: string,
    prs: number[],
    wait: 0 | 1,
    cause: string | null,
    asked: boolean,
    level: NoticeLevel,
    message: string,
  ): void {
    const { lastInsertRowid } = this.deps.db
      .prepare('INSERT INTO landing_notices(repo,prs,wait,cause,level,message) VALUES(?,?,?,?,?,?)')
      .run(repo, JSON.stringify(prs), wait, cause, asked ? 'important' : level, message);
    this.sendNotices(asked ? Number(lastInsertRowid) : undefined);
  }

  /** Sends what is not said yet, oldest first; in quiet hours only `now`, and it looks again later. */
  private sendNotices(now?: number): void {
    if (this.stopped) return;
    const db = this.deps.db;
    let due = db
      .prepare('SELECT id, prs, wait, level, message FROM landing_notices WHERE message IS NOT NULL ORDER BY id')
      .all() as {
      id: number;
      prs: string;
      wait: number;
      level: NoticeLevel;
      message: string;
    }[];
    if (!due.length) return;
    if (this.deps.quiet?.()) {
      this.quietTimer ??= setTimeout(() => {
        this.quietTimer = undefined;
        this.sendNotices();
      }, this.deps.quietEveryMs ?? 60_000).unref();
      due = due.filter((n) => n.id === now);
    }
    for (const n of due) {
      const prs = JSON.parse(n.prs) as number[];
      const count = `${prs.length} PR${prs.length === 1 ? '' : 's'}`;
      this.deps.notify(
        n.message.replace('{prs}', prs.map((pr) => `#${pr}`).join(', ')).replace('{count}', count),
        n.level,
      );
      const done = n.wait
        ? 'UPDATE landing_notices SET message=NULL WHERE id=?'
        : 'DELETE FROM landing_notices WHERE id=?';
      db.prepare(done).run(n.id);
    }
  }

  /** Resolves when the repository's current run has ended and its rows are set (tests wait on it). */
  async settled(repo: string): Promise<void> {
    await new Promise((resolve) => setImmediate(resolve));
    await this.checks.get(repo);
    await this.runs.get(repo);
  }

  /** The service stops: each lander gets SIGTERM; its rows stay running and wait again at the next start. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.quietTimer);
    for (const child of this.children.values()) killChild(child, 'SIGTERM');
  }

  private kick(repo: string): void {
    if (this.stopped || this.children.has(repo) || this.checks.has(repo)) return;
    if (!this.deps.readVerdict) return this.start(repo);
    let passed = new Set<number>();
    const check = this.dropSentBack(repo)
      .then((ids) => {
        passed = ids;
      })
      .finally(() => {
        this.checks.delete(repo);
        this.start(repo, passed);
      });
    this.checks.set(repo, check);
  }

  /**
   * B-441-T18: a waiting PR lands only when its newest verdict is APPROVE naming its head; the rest are left out, and said.
   * Rows requested while it reads are read too; it returns the ids that passed, the only rows start() may run.
   */
  private async dropSentBack(repo: string): Promise<Set<number>> {
    const passed = new Set<number>();
    const read = new Set<number>();
    for (;;) {
      const r = (
        this.deps.db
          .prepare("SELECT * FROM landings WHERE repo=? AND state='waiting' ORDER BY id")
          .all(repo) as unknown as LandingRow[]
      ).find((w) => !read.has(w.id));
      if (!r) return passed;
      read.add(r.id);
      let reason: string | null;
      let unread = false;
      try {
        const v = (await this.deps.readVerdict?.(repo, r.pr)) ?? null;
        reason =
          v === null
            ? 'no review verdict'
            : v.verdict === 'CHANGES'
              ? 'changes requested'
              : v.head === null
                ? 'the approval names no head'
                : v.head !== r.head
                  ? 'the approval names another head'
                  : null;
      } catch {
        reason = UNREAD;
        unread = true;
      }
      if (reason === null && r.asked_by === 'auto')
        try {
          reason = this.deps.autoRefusal
            ? await this.deps.autoRefusal(repo, r.pr, r.head)
            : 'automatic landing cannot be checked';
        } catch {
          reason = 'whether it may still land by itself could not be read';
          unread = true;
        }
      if (this.stopped) return passed; // the database may be closed; the rows wait for the next start
      if (reason === null) {
        passed.add(r.id);
        continue;
      }
      this.deps.db
        .prepare("UPDATE landings SET state='not-ready', reason=?, updated=? WHERE id=? AND state='waiting'")
        .run(reason, new Date().toISOString(), r.id);
      const notice = landingNotice({ repo, pr: r.pr, reason }, null);
      if (unread) this.sayWait(repo, [r], null, notice);
      else this.sayEnd(repo, [r.pr], askedByOwner([r]), notice);
    }
  }

  /** `passed`: when verdicts are read, only the rows whose verdict was read and matched in that check. */
  private start(repo: string, passed?: Set<number>): void {
    if (this.stopped || this.children.has(repo)) return;
    // B-562: the queue's PRs, each requested as 'one', are one run (--no-join, never a train); the owner's own
    // request is that PR alone
    const waiting = (
      this.deps.db
        .prepare("SELECT * FROM landings WHERE repo=? AND state='waiting' ORDER BY id")
        .all(repo) as unknown as LandingRow[]
    )
      .filter((r) => !passed || passed.has(r.id))
      .filter((r, _, all) => {
        const first = all[0]!;
        if (first.mode === 'train') return r.mode === 'train';
        return first.asked_by === 'owner' ? r === first : r.mode === 'one' && r.asked_by !== 'owner';
      });
    const cwd = this.deps.checkout(repo);
    if (!waiting.length || !cwd) return;
    const ids = waiting.map((r) => r.id);
    const mark = this.deps.db.prepare("UPDATE landings SET state='running', updated=? WHERE id=?");
    for (const id of ids) mark.run(new Date().toISOString(), id);
    const args = [
      this.deps.tool ?? INSTALLED_TOOL,
      // B-538: 'one' is --no-join, not --one: only the PRs named land, and the tool may build a train of them alone when
      // their run was only a selection of the tests (🦺 Harness B-206; with --one it stops with exit 11 instead)
      ...(waiting[0]!.mode === 'one' ? ['--no-join'] : []),
      ...waiting.map((r) => String(r.pr)),
      ...waiting.flatMap((r) => ['--expect', `${r.pr}=${r.head}`]),
      ...(this.deps.every ? ['--every', String(this.deps.every)] : []),
    ];
    // B-470: the service's PATH lacks Homebrew, so the tool's gh would not be found
    const env = gitCommandEnv(withPathKey({ ...process.env, GH_REPO: `voidbrain/${repo}` }), this.deps.toolDirs);
    delete env.GH_HOST;
    if (!ghOnPath(env)) {
      this.fail(
        repo,
        ids,
        `The GitHub CLI (gh) is not installed or not found on this Mac, so the lander for ${repo} did not start`,
      );
      return;
    }
    let gitEnv: NodeJS.ProcessEnv;
    try {
      gitEnv = landerGitEnv(cwd, env, this.deps.dataDir);
    } catch (e) {
      this.fail(repo, ids, e instanceof Error ? e.message : String(e));
      return;
    }
    const child = spawn(process.execPath, args, {
      cwd,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.children.set(repo, child);
    let tail = '';
    const keep = (b: Buffer) => (tail = (tail + b.toString('utf8')).slice(-4000));
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const limit = this.deps.timeoutMs ?? LANDER_TIMEOUT_MS;
    let timedOut = false;
    const end = () => {
      killChild(child, 'SIGTERM');
      // the tool ends its running watch first; one that does not end in a minute is killed
      setTimeout(() => child.exitCode === null && killChild(child, 'SIGKILL'), 60_000).unref();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      end();
    }, limit);
    timer.unref();
    const verdicts = this.watchVerdicts(repo, waiting, end);
    const run = new Promise<void>((resolve) => {
      let ended = false;
      // once per run: the repository is freed only here, after the child has exited or never started
      const done = async (end: { code: number | null } | { failed: string }) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        verdicts.stop();
        this.children.delete(repo);
        const lastLine = tail.trim().split('\n').at(-1)?.trim().slice(0, 300) ?? '';
        try {
          if (this.stopped) return;
          if ('failed' in end) this.fail(repo, ids, `Lander for ${repo} could not start in ${cwd}: ${end.failed}`);
          else if (timedOut)
            this.fail(
              repo,
              ids,
              `Lander for ${repo} ran over its time limit (${Math.round(limit / 60_000)} min) and was stopped`,
              'not-ready',
              124,
            );
          else await this.settle(repo, ids, end.code, lastLine, verdicts.out);
        } finally {
          resolve();
          if (!this.stopped && 'code' in end && end.code !== 10) this.kick(repo);
        }
      };
      // an error after the child started (a failed kill) is not its end: its exit is
      child.on('error', (e) => {
        if (child.pid === undefined) void done({ failed: e.message.slice(0, 300) });
      });
      child.once('exit', (code) => void done({ code }));
    });
    this.runs.set(repo, run);
  }

  /**
   * F-191-T24: while a lander runs, its PRs' verdicts are read again: at the first CHANGES, or when one cannot be read
   * VERDICT_FAILURES times in a row, the lander is stopped (`end`). `out` gives the PRs' row ids that must not land, and why.
   */
  private watchVerdicts(repo: string, rows: LandingRow[], end: () => void): { out: Map<number, string>; stop(): void } {
    const out = new Map<number, string>();
    const read = this.deps.readVerdict;
    if (!read) return { out, stop: () => undefined };
    const failures = new Map<number, number>();
    let busy = false,
      over = false;
    const look = async () => {
      if (busy || over) return;
      busy = true;
      for (const r of rows) {
        try {
          if ((await read(repo, r.pr))?.verdict === 'CHANGES') out.set(r.id, 'changes requested');
          failures.delete(r.id);
        } catch {
          const n = (failures.get(r.id) ?? 0) + 1;
          failures.set(r.id, n);
          if (n >= VERDICT_FAILURES) out.set(r.id, UNREAD);
        }
        if (over) return;
      }
      busy = false;
      if (!out.size) return;
      stop();
      end();
    };
    const timer = setInterval(() => void look(), this.deps.verdictEveryMs ?? VERDICT_EVERY_MS).unref();
    const stop = () => {
      over = true;
      clearInterval(timer);
    };
    return { out, stop };
  }

  /** A run that never reached GitHub's answer: its rows end with the reason, and the owner is told. */
  private fail(repo: string, ids: number[], why: string, state: LandingState = 'failed', code = 127): void {
    // F-191-T22: with a code of its own the run counts as a try
    const set = this.deps.db.prepare('UPDATE landings SET state=?, exit_code=?, reason=?, updated=? WHERE id=?');
    for (const id of ids) set.run(state, code, why.slice(0, 500), new Date().toISOString(), id);
    const rows = this.rows().filter((r) => ids.includes(r.id));
    this.sayWait(repo, rows, why, `${why}. Not landed: {count}.`);
  }

  /** `out`: the PRs a verdict stopped the run for (watchVerdicts); the others that did not land yet wait again. */
  private async settle(
    repo: string,
    ids: number[],
    code: number | null,
    lastLine: string,
    out = new Map<number, string>(),
  ): Promise<void> {
    const db = this.deps.db;
    const now = new Date().toISOString();
    const rows = ids.map((id) => db.prepare('SELECT * FROM landings WHERE id=?').get(id) as unknown as LandingRow);
    const set = db.prepare('UPDATE landings SET state=?, exit_code=?, reason=?, updated=? WHERE id=?');
    // exit 10: another lander (a session's, say) holds the repository; the rows wait and NERV tries again
    if (code === 10) {
      for (const r of rows) set.run('waiting', code, lastLine, now, r.id);
      this.sayWait(
        repo,
        rows,
        null,
        `Lander for ${repo} is waiting: ${lastLine || exitWords(code)}. NERV tries again later. Waiting: {prs}.`,
        'debug',
      );
      setTimeout(() => this.kick(repo), this.deps.retryMs ?? 5 * 60_000).unref();
      return;
    }
    // exit 9: a stale train branch; deleting it is the owner's step, so the rows fail and are never retried
    if (code === 9) {
      for (const r of rows) set.run('failed', code, lastLine, now, r.id);
      this.sayWait(
        repo,
        rows,
        `exit 9: ${lastLine}`,
        `Lander for ${repo} stopped before anything was pushed (exit 9: ${exitWords(9)}): ${lastLine}. ` +
          `Delete that branch, then land {prs} again.`,
      );
      return;
    }
    const landed: number[] = [];
    const back: number[] = [];
    let ended = false;
    for (const r of rows) {
      let outcome: { state: LandingState; reason: string };
      let job: string | null = null;
      try {
        const raw = await (this.deps.readPr ?? ghPr)(repo, r.pr);
        const pr = parsePrState(repo, r.pr, raw);
        job = jobOfBranch(pr.headBranch);
        outcome = landingOutcome(pr, r.head, failedChecks(pr, raw), lastLine || (code === 0 ? '' : exitWords(code)));
      } catch (e) {
        outcome = {
          state: 'not-ready',
          reason: `GitHub could not be read after the lander (${e instanceof Error ? e.message.slice(0, 200) : 'error'})`,
        };
      }
      const verdict = outcome.state === 'merged' ? undefined : out.get(r.id);
      if (out.size && outcome.state !== 'merged') {
        // F-191-T24: stopped by NERV, so no try: no exit code
        set.run(verdict ? 'not-ready' : 'waiting', null, verdict ?? null, now, r.id);
        if (!verdict) continue;
        back.push(r.pr);
        const notice = landingNotice({ repo, pr: r.pr, reason: verdict }, job);
        if (verdict === UNREAD) this.sayWait(repo, [r], null, notice);
        else this.sayEnd(repo, [r.pr], askedByOwner([r]), notice);
        continue;
      }
      set.run(outcome.state, code ?? 137, outcome.reason, now, r.id); // F-191-T22: ended by a signal: a try too
      if (outcome.state === 'merged') landed.push(r.pr);
      else {
        back.push(r.pr);
        let notice = landingNotice({ repo, pr: r.pr, reason: outcome.reason }, job);
        if (
          job &&
          (outcome.state === 'failed' || outcome.state === 'conflict') &&
          this.proposeFollowup(repo, r.pr, job, outcome.reason)
        )
          notice += ` A follow-up card for coding job ${job} waits for your approval.`;
        if (outcome.state === 'not-ready' && !sentBackOnHead(code, outcome.reason))
          this.sayWait(repo, [r], null, notice);
        else {
          ended = true;
          this.sayEnd(repo, [r.pr], askedByOwner([r]), notice);
        }
      }
    }
    // one PR that did not land has its own line already
    if (landed.length || (ended && rows.length > 1))
      this.sayEnd(repo, landed, false, runNotice(repo, code, landed, back));
  }

  /** F-191-T12: the owner's follow-up card for the job whose PR did not land; a refusal leaves the notice as it was. */
  private proposeFollowup(repo: string, pr: number, job: string, reason: string): boolean {
    try {
      return this.deps.proposeFollowup?.(job, followupPrompt({ repo, pr, reason })) ?? false;
    } catch {
      return false;
    }
  }
}
