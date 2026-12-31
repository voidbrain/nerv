/**
 * F-191-T07: NERV's lander (docs/design/F-191-T02.md, build part 3). A `landings` table; one lander child per
 * repository running the installed Harness tool tools/merge-when-green.mjs with --expect (never in this process: the
 * tool's per-repository lock counts a holder whose command line lacks merge-when-green as stale); after every exit each
 * PR is read from GitHub, and every PR that did not land becomes an inbox notice naming the PR, the failed check and
 * its log link, and the coding job whose branch it is, if any (F-191-T12: a failed check or a conflict also proposes that
 * job's coding.followup_job card). A run that landed nothing is said too. Restart puts running rows back to waiting; exit 9
 * is failed with a notice, never retried. B-538-T02: a PR is said once when it waits and once at its end, not in quiet hours.
 */
import type { NoticeLevel } from './notice-level.ts';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { gitCommandEnv, landerGitEnv } from './coding-job.ts';
import { inLanguage } from './notice-italian.ts';
import { exitWords } from './lander-exit.ts';
import type { PrTarget } from './github-actions.ts';
import { killChild } from './kill-child.ts';
import { leftoverRuns, processSays } from './lander-leftover.ts';
import { landingNotice, landingOutcome, runNotice, sentBackOnHead } from './lander-words.ts';
export { exitWords, landingNotice, landingOutcome, runNotice, sentBackOnHead };
import { JOB_BRANCH } from './pr-roles.ts';
import { LandingRounds } from './landing-rounds.ts';
import type { MayLand } from './may-land.ts';
import { GitSettingsUndecided } from './shared-git-config.ts';
import { later, rounds, soon } from './watch-rounds.ts';
import { failedChecks, parsePrState, PR_VIEW_FIELDS } from './pr-state.ts';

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
  /** B-538-T02: who asked; the owner is answered at once. 'auto', 'closing' (records alone): NERV by itself, asked again
   * just before it lands (F-191-T11, F-192-T06). */
  asked_by: 'owner' | 'queue' | 'auto' | 'closing';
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

/** A coding job's branch is coding/<jobId> (coding-job.ts): that job owns the PR. */
export function jobOfBranch(branch: string): string | null {
  return JOB_BRANCH.exec(branch)?.[1] ?? null;
}

const OFF = 'automatic landing is off';
const askedByOwner = (rows: LandingRow[]): boolean => rows.some((r) => r.asked_by === 'owner');

export interface LanderDeps {
  db: DatabaseSync;
  /** The checkout of a repository of the coding allowlist, where the tool builds its trains. */
  checkout(repo: string): string | undefined;
  notify(message: string, level: NoticeLevel): void;
  /** NERV's data folder, where the shared Git config that a lander goes by is kept (`landerGitEnv`). */
  dataDir?: string;
  /** Asks the owner about the repository's Git settings (src/git-settings.ts); his answer ends in `again`. */
  undecided?(repo: string): void;
  /** B-538-T02: NERV's quiet hours now: a message is held, not dropped, and looked at again every `quietEveryMs`. */
  quiet?(): boolean;
  quietEveryMs?: number;
  /** `gh pr view --json` of a PR (tests pass a fake gh on PATH instead). */
  readPr?(repo: string, pr: number): unknown;
  /** B-441-T18: whether a PR has the approval it needs, asked again just before it lands: only an APPROVE of the row's
   * head lets it land; anything else, a reader that throws included, keeps it out. */
  readVerdict?(repo: string, pr: number): Promise<MayLand | null>;
  watchVerdict?(): NonNullable<LanderDeps['readVerdict']>; // B-653: a new reader for each run's look at the verdicts
  updateWaits?(): boolean; // F-256-T18: an update of NERV waits for what runs, so no lander starts
  taken?(repo: string, pr: number): boolean; // F-256-T13: another worker has it or its project (src/at-work.ts)
  /**
   * F-191-T11: whether NERV may land by itself (config autoLand; absent: it may). When not, no row NERV asked for starts,
   * and its lander at work is stopped as for a verdict taken back; the owner's own Land stays his act.
   */
  automatic?(): boolean;
  /**
   * F-191-T11: why a PR automatic landing asked for may not land any more, read again just before it lands (the switch,
   * its queue, its base), or null when it may; a reader that throws keeps it out.
   */
  autoRefusal?(repo: string, pr: number, head: string, by: LandingRow['asked_by']): Promise<string | null>;
  /**
   * F-192-T05: a pull request of a coding job that did not land goes to the project keeper, whose repair needs no press.
   * True when it did; false (or a throw) leaves the notice as it was.
   */
  handBack?(jobId: string, target: PrTarget & { why: string }): boolean;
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
    ['pr', 'view', String(pr), '--repo', `voidbrain/${repo}`, '--json', `${PR_VIEW_FIELDS},mergeCommit`],
    { encoding: 'utf8', env, timeout: 20_000 },
  );
  return JSON.parse(stdout) as unknown;
}

export class Lander {
  private readonly deps: LanderDeps;
  /** F-192-T06: the rounds, repairs and lander runs, in the same database. */
  private readonly rounds: LandingRounds;
  private readonly children = new Map<string, ChildProcess>();
  private readonly runs = new Map<string, Promise<void>>();
  /** Repositories whose waiting PRs' verdicts are being read again (B-441-T18). */
  private readonly checks = new Map<string, Promise<void>>();
  private quietTimer?: NodeJS.Timeout;
  private stuckTimer?: NodeJS.Timeout;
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
    // F-192-T06: the commit a landing left, and whether the main branch was seen to hold it ('held', 'missing')
    for (const column of ['merged_as', 'proof'])
      if (!deps.db.prepare("SELECT 1 FROM pragma_table_info('landings') WHERE name=?").get(column))
        deps.db.exec(`ALTER TABLE landings ADD COLUMN ${column} TEXT`);
    this.rounds = new LandingRounds(deps.db);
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
    soon(`The lander of ${target.repo}`, () => this.kick(target.repo));
    return this.deps.db.prepare('SELECT * FROM landings WHERE id=?').get(lastInsertRowid) as unknown as LandingRow;
  }

  /** At service start: rows a stopped lander left running wait again, and every repository with waiting rows runs. */
  resume(): void {
    this.rounds.interrupted();
    this.deps.db
      .prepare("UPDATE landings SET state='waiting', updated=? WHERE state='running'")
      .run(new Date().toISOString());
    for (const { repo } of this.deps.db.prepare("SELECT DISTINCT repo FROM landings WHERE state='waiting'").all() as {
      repo: string;
    }[])
      this.kick(repo);
    this.sendNotices();
    this.freeStuck();
    this.stuckTimer ??= rounds('The look for landers', () => this.freeStuck(), this.deps.retryMs ?? 5 * 60_000).unref();
  }

  /** F-192-T06: whether a lander that an earlier NERV started still holds the repository (src/lander-leftover.ts). */
  private leftover = (repo: string): boolean =>
    !this.children.has(repo) && leftoverRuns(this.rounds, repo, this.deps.tool ?? INSTALLED_TOOL, this.deps.automatic);

  /** F-192-T06: the end of each lander that has none is looked for, and one past its limit is stopped. */
  private freeStuck(): void {
    for (const { repo } of this.rounds.openRuns()) this.leftover(repo);
  }

  /** The repository's waiting landings start now, unless one runs. */
  again(repo: string): void {
    this.kick(repo);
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
      const say = () => ((this.quietTimer = undefined), this.sendNotices());
      this.quietTimer ??= later("The lander's notices", say, this.deps.quietEveryMs ?? 60_000).unref();
      due = due.filter((n) => n.id === now);
    }
    for (const n of due) {
      const prs = JSON.parse(n.prs) as number[];
      const count = `${prs.length} PR${prs.length === 1 ? '' : 's'}`;
      const words = n.message.replace('{prs}', prs.map((pr) => `#${pr}`).join(', ')).replace('{count}', count);
      this.deps.notify(inLanguage(words, this.deps.language?.() ?? 'en'), n.level);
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
    clearInterval(this.stuckTimer);
    for (const child of this.children.values()) killChild(child, 'SIGTERM');
  }

  private switchedOff = (r: LandingRow): boolean => r.asked_by !== 'owner' && this.deps.automatic?.() === false;

  private kick(repo: string): void {
    if (this.stopped || this.children.has(repo) || this.checks.has(repo)) return;
    if (!this.deps.readVerdict) return this.start(repo);
    const go = (ids: Set<number>) => (this.checks.delete(repo), this.start(repo, ids));
    const check = this.dropSentBack(repo)
      .then(go, () => go(new Set()))
      .catch((e: unknown) => this.tryLater(repo, 'did not start', e));
    this.checks.set(repo, check);
  }

  /** An error of its own, as while config.json cannot be read, ends no timer: the rows wait for the next run. */
  private tryLater(repo: string, what: string, e: unknown): void {
    console.error(`The lander of ${repo} ${what}: ${e instanceof Error ? e.message : String(e)}`);
    this.deps.db.prepare("UPDATE landings SET state='waiting' WHERE repo=? AND state='running'").run(repo);
    this.kickLater(repo);
  }

  private kickLater = (repo: string): void =>
    void later(`The lander of ${repo}`, () => this.kick(repo), this.deps.retryMs ?? 5 * 60_000).unref();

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
        const off = this.switchedOff(r);
        const v = off ? null : ((await this.deps.readVerdict?.(repo, r.pr)) ?? null);
        reason = off
          ? OFF
          : v === null
            ? 'no review verdict'
            : v.verdict !== 'APPROVE'
              ? (v.why ?? 'changes requested')
              : v.head !== r.head
                ? `the approval names ${v.head ? 'another' : 'no'} head`
                : null;
      } catch {
        reason = UNREAD;
        unread = true;
      }
      if (reason === null && (r.asked_by === 'auto' || r.asked_by === 'closing'))
        try {
          reason = this.deps.autoRefusal
            ? await this.deps.autoRefusal(repo, r.pr, r.head, r.asked_by)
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
    // F-256-T13, F-256-T18: an update that waits, a keeper's repair and a pull request being read end first.
    const taken = waiting.some((r) => this.deps.taken?.(repo, r.pr));
    if (this.leftover(repo) || this.deps.updateWaits?.() || taken) return this.kickLater(repo);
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
      const why = e instanceof Error ? e.message : String(e);
      if (!(e instanceof GitSettingsUndecided)) return this.fail(repo, ids, why);
      // F-239-T02: they wait for the owner's answer, which he is asked once for the repository.
      const wait = this.deps.db.prepare("UPDATE landings SET state='waiting', reason=?, updated=? WHERE id=?");
      for (const id of ids) wait.run(why.slice(0, 500), new Date().toISOString(), id);
      this.deps.undecided?.(repo);
      return this.kickLater(repo);
    }
    const child = spawn(process.execPath, args, {
      cwd,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.children.set(repo, child);
    const limit = this.deps.timeoutMs ?? LANDER_TIMEOUT_MS;
    this.rounds.runBegan(repo, {
      pid: child.pid ?? null,
      born: child.pid ? (processSays(child.pid)?.born ?? null) : null,
      prs: waiting.map((r) => r.pr),
      // past its limit it is stopped, and gets a minute for that
      limitMs: limit + 2 * 60_000,
    });
    let tail = '';
    const keep = (b: Buffer) => (tail = (tail + b.toString('utf8')).slice(-4000));
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    let timedOut = false;
    const end = () => {
      killChild(child, 'SIGTERM');
      // the tool ends its running watch first; one that does not end in a minute is killed
      const kill = () => child.exitCode === null && killChild(child, 'SIGKILL');
      later(`The end of the lander of ${repo}`, kill, 60_000).unref();
    };
    const late = () => ((timedOut = true), end());
    const timer = later(`The limit of the lander of ${repo}`, late, limit).unref();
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
          this.rounds.runEnded(repo);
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
      const over = (e: Parameters<typeof done>[0]) => void done(e).catch((x) => this.tryLater(repo, 'broke off', x));
      // an error after the child started (a failed kill) is not its end: its exit is
      child.on('error', (e) => {
        if (child.pid === undefined) over({ failed: e.message.slice(0, 300) });
      });
      child.once('exit', (code) => over({ code }));
    });
    this.runs.set(repo, run);
  }

  /**
   * F-191-T24: while a lander runs, its PRs' verdicts are read again: at the first CHANGES, or when one cannot be read
   * VERDICT_FAILURES times in a row, the lander is stopped (`end`). `out` gives the PRs' row ids that must not land, and why.
   */
  private watchVerdicts(repo: string, rows: LandingRow[], end: () => void): { out: Map<number, string>; stop(): void } {
    const out = new Map<number, string>();
    const read = this.deps.watchVerdict?.() ?? this.deps.readVerdict;
    if (!read) return { out, stop: () => undefined };
    const failures = new Map<number, number>();
    let busy = false,
      over = false;
    const look = async () => {
      if (busy || over) return;
      busy = true;
      for (const r of rows) {
        try {
          if (this.switchedOff(r)) out.set(r.id, OFF);
          else if ((await read(repo, r.pr))?.verdict === 'CHANGES') out.set(r.id, 'changes requested');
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
    const timer = rounds('The look at the verdicts', look, this.deps.verdictEveryMs ?? VERDICT_EVERY_MS).unref();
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
      return this.kickLater(repo);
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
      let mergedAs: string | null = null;
      try {
        const raw = await (this.deps.readPr ?? ghPr)(repo, r.pr);
        const pr = parsePrState(repo, r.pr, raw);
        job = jobOfBranch(pr.headBranch);
        if (pr.state === 'merged') {
          const { oid } = (raw as { mergeCommit?: { oid?: unknown } | null }).mergeCommit ?? {};
          mergedAs = typeof oid === 'string' ? oid : pr.head;
        }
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
      db.prepare('UPDATE landings SET merged_as=? WHERE id=?').run(mergedAs, r.id);
      if (outcome.state === 'merged') landed.push(r.pr);
      else {
        back.push(r.pr);
        let notice = landingNotice({ repo, pr: r.pr, reason: outcome.reason }, job);
        if (
          job &&
          (outcome.state === 'failed' || outcome.state === 'conflict') &&
          this.handBack({ repo, pr: r.pr, head: r.head }, job, outcome.reason)
        )
          notice += ' A repair starts by itself.';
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

  private handBack(target: PrTarget, job: string, why: string): boolean {
    try {
      return this.deps.handBack?.(job, { ...target, why }) ?? false;
    } catch {
      return false;
    }
  }
}
