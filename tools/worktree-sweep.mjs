#!/usr/bin/env node
// F-147-T02: parallel lanes each hold an install (one node_modules per worktree) and build output; left behind they
// filled a 926 GB disk on 2026-12-15. `node tools/worktree-sweep.mjs [--apply] [--idle N]` lists the repository's
// worktrees with the size of their installs and build output (node_modules, dist, .angular/cache at the top level and
// one folder down, only when git ignores them). With --apply it frees them in a worktree that is clean, whose commit
// is on the remote, that nothing touched for N minutes (default 30; the last HEAD move or install) and that no process
// uses (its working folder or a file it holds open is inside); a worktree whose branch is merged is removed instead:
// its reflog shows a commit the lane made (a fast-forward, reset or pull alone never counts) since the branch was last
// created or renamed, made in this worktree, and its head is on the default branch; it stays, with the reason, when it
// holds ignored files that no command rebuilds, a change hidden with git update-index, or (B-224) the only name of a
// commit made there with HEAD detached. A detached worktree is never
// removed, except (B-200-T01) a coding job's as a job runner makes it (`<repo>.worktrees/job-<id>`, detached, its
// branch coding/<id>) whose branch has a commit the job made there, all its commits on the default branch, and which
// the job runner's database (worktreeSweep.jobsDatabase in .harness.json, a SQLite file opened read only; optional)
// does not show running, interrupted or able to resume; a job with no commits of its own may still resume, so it
// stays. A dry run (the default) only says what it would do. It never touches the primary checkout, a locked worktree,
// a dirty or unpushed one, or one a process uses (lsof, else /proc; when neither gives a whole list, none is touched),
// and checks the processes again just before it acts.
// F-147-T03: `--check-disk` (and diskCheck, which deps:install runs first) refuses heavy work below disk.minFreeGB of
// free space (.harness.json, default 10; 0 turns it off): exit 1 below it, 2 on an invalid setting.
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const INSTALLS = ['node_modules', 'dist', join('.angular', 'cache')];
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); // B-188
  if (r.error?.code === 'ENOBUFS') throw Error(`git ${args.join(' ')}: the output is over 256 MiB, too large to read`);
  return r.status === 0 ? r.stdout.trim() : null;
};
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** The repository's worktrees, the primary checkout first, from `git worktree list --porcelain`. */
export function worktrees(cwd) {
  const out = git(cwd, 'worktree', 'list', '--porcelain');
  if (out === null) throw Error('not a git repository');
  return out
    .split('\n\n')
    .filter(Boolean)
    .map((block, i) => {
      const w = { primary: i === 0 };
      for (const line of block.split('\n')) {
        const [key, ...rest] = line.split(' ');
        const value = rest.join(' ');
        if (key === 'worktree') w.path = real(value);
        else if (key === 'HEAD') w.head = value;
        else if (key === 'branch') w.branch = value.replace(/^refs\/heads\//, '');
        else if (['bare', 'locked', 'prunable', 'detached'].includes(key)) w[key] = true;
      }
      return w;
    });
}

/** The installs and build output a worktree holds that git ignores (a tracked dist is source, never an install). */
export function installs(dir) {
  const bases = [''];
  for (const d of readdirSync(dir, { withFileTypes: true }))
    if (d.isDirectory() && !d.name.startsWith('.') && !INSTALLS.includes(d.name)) bases.push(d.name);
  const found = bases.flatMap((b) => INSTALLS.map((i) => join(b, i))).filter((p) => existsSync(join(dir, p)));
  if (!found.length) return [];
  const r = spawnSync('git', ['-C', dir, 'check-ignore', ...found], { encoding: 'utf8' });
  const ignored = new Set(r.stdout.split('\n').filter(Boolean));
  return found.filter((p) => ignored.has(p));
}

/** Kilobytes under each path (du -sk); null when du does not answer. */
function kilobytes(dir, paths) {
  if (!paths.length) return 0;
  const r = spawnSync('du', ['-sk', ...paths], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0 && !r.stdout) return null;
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .reduce((sum, line) => sum + Number(line.split(/\s/)[0]), 0);
}
export const human = (kb) =>
  kb === null
    ? '? KB'
    : kb >= 1048576
      ? `${(kb / 1048576).toFixed(1)} GB`
      : kb >= 1024
        ? `${(kb / 1024).toFixed(1)} MB`
        : `${kb} KB`;

/** Each worktree with its installs and (unless sizes is false: no du, check:freshness) their size in KB. */
export function list(cwd, { sizes = true } = {}) {
  return worktrees(cwd)
    .filter((w) => !w.bare && !w.prunable && existsSync(w.path))
    .map((w) => {
      const paths = installs(w.path);
      return { ...w, installs: paths, kb: sizes ? kilobytes(w.path, paths) : null };
    });
}

// B-211: outside a UTF-8 locale lsof writes each byte of a non-ASCII letter as \xNN; and an accent may be stored as a
// letter of its own, so both sides are compared in the composed form too.
const lsofName = (name) =>
  name
    .replace(/(?:\\x[0-9a-f]{2})+/gi, (bytes) => Buffer.from(bytes.replaceAll('\\x', ''), 'hex').toString('utf8'))
    .normalize();

/** Every process's working folder and open files ({ pid, path }): lsof (-n -P: no name lookups, so it is quick), or
 * /proc where lsof is not installed; null when there is no whole list: lsof failed, was stopped or took longer than
 * timeout (ms), or this process itself is not in it (review of #681). */
export function processFiles({ timeout = 60_000 } = {}) {
  const r = spawnSync('lsof', ['-w', '-n', '-P', '-Fpn'], {
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    timeout,
    killSignal: 'SIGKILL',
  });
  const out = [];
  if (r.error?.code !== 'ENOENT') {
    if (r.error || r.status !== 0) return null;
    let pid;
    for (const line of r.stdout.split('\n'))
      if (line[0] === 'p') pid = Number(line.slice(1));
      else if (line[0] === 'n' && line[1] === '/') out.push({ pid, path: lsofName(line.slice(1)) });
  } else if (existsSync('/proc'))
    for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p)))
      try {
        out.push({ pid: Number(pid), path: readlinkSync(`/proc/${pid}/cwd`) });
        for (const fd of readdirSync(`/proc/${pid}/fd`))
          try {
            out.push({ pid: Number(pid), path: readlinkSync(`/proc/${pid}/fd/${fd}`) });
          } catch {
            /* closed meanwhile */
          }
      } catch {
        /* gone, or not ours to read */
      }
  return out.some((f) => f.pid === process.pid) ? out : null;
}
/** The first process ({ pid, path }) that uses the folder, a real path; undefined when none does; null when that cannot
 * be told: no whole process list, or a name lsof writes in a form of its own (a backslash or a control character). Only
 * undefined means free. */
export function processUsing(files, dir) {
  if (files === null || /[\\\p{Cc}]/u.test(dir)) return null;
  const forms = [...new Set([dir, dir.normalize()])];
  return files.find(({ path }) => forms.some((form) => path === form || path.startsWith(form + sep)));
}

const ancestor = (root, commit, tip) =>
  spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', commit, tip], { stdio: 'ignore' }).status === 0;

// A job runner keeps a usage-limited session's resume armed for a day past its reset (NERV: resetAt + 24 h).
const RESUME_GRACE_MS = 24 * 60 * 60 * 1000;
// A later run, or a job outside a queue, that stopped at a usage limit leaves no reset time, only a failed run: the
// longest limit is a week, then the day above.
const FAILED_RUN_MS = 8 * 24 * 60 * 60 * 1000;
/** B-200-T01: a job runner's coding jobs as its database sees them, the contract in parallel-work.md ("Free the lane's
 * disk"): tables queue_jobs(job_id, state) and eva_jobs(id, state, started), a job's runs coding-<id>, then
 * coding-<id>-c, -p or -r and 4 hex; queue_jobs may have reset_at. A job id gives 'active' (a queue job running or
 * interrupted, or failed with a reset_at less than a day past (a usage limit: it resumes), or its last run failed or
 * timed out in the last 8 days, or in any state but completed, cancelled, not_started or reconciled), 'finished' or
 * undefined (not in the database). Null when the database is missing
 * or cannot be read (the sweep then keeps every job worktree); nothing is ever written. */
function jobStates(path, now) {
  if (!path || !existsSync(path)) return null;
  let db;
  try {
    // Loaded here, so a project without the setting (and deps:install, which imports this file) never needs node:sqlite.
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    db = new DatabaseSync(path, { readOnly: true });
    // A queue job stopped by a usage limit ends failed with a reset time and resumes after it (reset_at, when present;
    // never cleared, so it counts for a day past the reset, the job runner's resume window, whether or not a resume was armed).
    const limited = db.prepare("SELECT 1 FROM pragma_table_info('queue_jobs') WHERE name = 'reset_at'").get();
    const queue = db.prepare(
      `SELECT state, ${limited ? 'reset_at' : 'NULL'} AS resetAt FROM queue_jobs WHERE job_id = ?`,
    );
    const runs = db.prepare("SELECT id, state, started FROM eva_jobs WHERE id LIKE 'coding-%' ORDER BY started");
    return {
      state(id) {
        const queued = queue.all(id);
        // A job's runs are coding-<id>, then coding-<id>-c<4 hex> (a continuation), -p<4 hex> (a restart after an
        // install) and -r<4 hex> (a resume).
        const run = `coding-${id}`;
        const own = runs
          .all()
          .filter((r) => r.id === run || (r.id.startsWith(run) && /^-[cpr][0-9a-f]{4}$/.test(r.id.slice(run.length))));
        if (!queued.length && !own.length) return undefined;
        if (
          queued.some(
            (q) =>
              q.state === 'running' ||
              q.state === 'interrupted' ||
              (q.state === 'failed' && q.resetAt && !(Date.parse(q.resetAt) + RESUME_GRACE_MS <= now)),
          )
        )
          return 'active';
        const last = own.at(-1);
        if (!last || ['completed', 'cancelled', 'not_started', 'reconciled'].includes(last.state)) return 'finished';
        const stopped = last.state === 'failed' || last.state === 'timed_out';
        return stopped && Date.parse(last.started) + FAILED_RUN_MS <= now ? 'finished' : 'active';
      },
      close: () => db.close(),
    };
  } catch {
    db?.close();
    return null;
  }
}

// A reflog message of a commit made there.
const AUTHORED = /^commit(?: \((?:amend|merge)\))?:/;

// B-200-T01: a coding job's worktree, `<repo>.worktrees/job-<id>` as a job runner makes it: its id; null for any other
// worktree.
function jobId(root, w) {
  const name = basename(w.path);
  if (!name.startsWith('job-') || name.length === 4) return null;
  return dirname(w.path) === join(dirname(root), `${basename(root)}.worktrees`) ? name.slice(4) : null;
}

// B-200-T01: why a detached coding job's worktree is not merged; null when it is. A job runner points a job's HEAD at
// its branch tip before every run, so a job that never committed has its head on the default branch too, and may still
// resume (`worktree add -b` again). Merged only when the job made a commit itself (a `commit` entry in this worktree's
// HEAD log or the branch's log, for a commit its branch still has: a fast-forward, reset, `branch -f` or update-ref to
// another's commit never counts), and the branch tip and the worktree's head are on the default branch.
function jobUnmerged(root, w, main, tip, id) {
  const ref = `refs/heads/coding/${id}`;
  const head = git(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (!head) return `no branch coding/${id}`;
  const log = (dir, name) => (git(dir, 'reflog', 'show', '--format=%H %gs', name) ?? '').split('\n');
  const made = [...log(w.path, 'HEAD'), ...log(root, ref)].filter((e) => AUTHORED.test(e.slice(e.indexOf(' ') + 1)));
  if (!made.some((e) => ancestor(root, e.split(' ')[0], head)))
    return 'no commits of its own in its logs, the job may resume';
  if (!ancestor(root, head, tip) || !ancestor(root, w.head, tip)) return `its commits are not on ${main}`;
  return null;
}

// A commit made by picking another: `git cherry-pick` (its fast-forward makes none), and each step of a rebase, also of
// `git pull --rebase`.
const CHERRY_PICKED = /^(?:cherry-pick: (?!fast-forward$)|commit \(cherry-pick\): )/;
const PICKED = /^(?:rebase|pull)\b.* \((?:pick|reword|edit|squash|fixup|continue)\): /;
// The branch starts again for another task: `git branch -m`, or created anew over an old one (`-B`, `branch -f`).
const RESTARTED = /^branch: (?:renamed|reset) /i;

// Why a lane's worktree is not merged; null when it is. Merged: the lane authored a commit (its reflog has a commit,
// commit (amend) or commit (merge) entry; a fast-forward, reset or pull alone never counts, re-check of #551), and its
// head is on the default branch. B-210: such a commit must still be in the branch, whether origin has the branch or
// the lander deleted it: a lane that dropped its commit and followed the default branch has landed nothing, and the
// commit can be on origin's branch only. A cherry-pick or a rebase that picked commits counts too. Only what the
// branch did since it was last renamed or created anew counts, and only a commit made in this worktree (its own HEAD
// log has it): one that just checked a landed branch out may be for the next task (reviews of #681).
function unmerged(root, w, main, tip) {
  if (!tip) return `no origin/${main} to compare with`;
  if (w.detached || !w.branch) return "detached, not a coding job's";
  if (w.branch === main) return `on ${main}`;
  if (!ancestor(root, w.head, tip)) return `its commits are not on ${main}`;
  const log = (dir, name) =>
    (git(dir, 'reflog', 'show', '--format=%H %gs', name) ?? '')
      .split('\n')
      .map((entry) => [entry.split(' ')[0], entry.slice(entry.indexOf(' ') + 1)]);
  const ref = `refs/heads/${w.branch}`;
  const entries = log(root, ref);
  const restart = entries.findIndex(([, message]) => RESTARTED.test(message));
  const since = entries.slice(0, restart < 0 ? undefined : restart);
  const own = log(w.path, 'HEAD');
  // The branch's log shows a rebase only as finished, which a lane with no commits gets too; the HEAD log has the pick
  // just before it.
  const rebased = own.flatMap(([commit, message], k) =>
    message.endsWith(`(finish): returning to ${ref}`) && own[k + 1]?.[0] === commit && PICKED.test(own[k + 1][1])
      ? [commit]
      : [],
  );
  const made = since
    .filter(
      ([commit, message]) =>
        AUTHORED.test(message) ||
        CHERRY_PICKED.test(message) ||
        (message.includes(' (finish): ') && rebased.includes(commit)),
    )
    .filter(([commit]) => ancestor(root, commit, w.head));
  if (!made.length) return 'no commit of its own in its logs and on its branch, its task may not have started';
  const here = new Set(
    own.map(([commit, message]) => (AUTHORED.test(message) || CHERRY_PICKED.test(message) ? commit : '')),
  );
  if (made.some(([commit]) => here.has(commit) || rebased.includes(commit))) return null;
  return 'merged, but no commit of its branch was made in this worktree (remove it by hand when its task is over)';
}

function defaultBranch(root) {
  try {
    const b = JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8')).defaultBranch;
    if (b) return b;
  } catch {
    /* no stamp */
  }
  return git(root, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD')?.replace(/^origin\//, '') ?? 'main';
}

// Milliseconds since the epoch of the last HEAD move in this worktree (its reflog entry's date, not the commit's: an old
// commit can be checked out just now) or the last change to its installs. An unreadable date counts as now.
function lastTouched(w) {
  const moved = git(w.path, 'log', '-g', '-1', '--date=unix', '--format=%gd', 'HEAD')?.match(/@\{(\d+)\}$/)?.[1];
  const times = [moved ? Number(moved) * 1000 : Date.now()];
  for (const p of w.installs) times.push(statSync(join(w.path, p)).mtimeMs);
  return Math.max(...times);
}

// What a build, a test run, the harness or the system writes again: never a reason to keep a landed worktree.
const REBUILT =
  /(?:^|\/)(?:node_modules\/?|dist\/|\.angular\/|\.DS_Store)$|^(?:docs\/BACKLOG\.md|\.test-report\.txt|\.test-timings\.txt)$/;
// Also rebuilt, but only at the top or beside a package.json: elsewhere (docs/coverage/) it can be someone's notes.
const PACKAGE_OUTPUT = /^(.*\/)?(?:coverage|\.cache)\/$/;
function rebuilt(dir, path) {
  if (REBUILT.test(path)) return true;
  const at = PACKAGE_OUTPUT.exec(path);
  return at !== null && (!at[1] || existsSync(join(dir, at[1], 'package.json')));
}
const OUTCOMES = '.harness/review-outcomes.json';
/** Whether the worktree's committed maintenance reviews hold every outcome of its OUTCOMES file, the input `maintenance
 * review` leaves behind; a draft not yet recorded exists nowhere else. */
function outcomesRecorded(dir) {
  try {
    const read = (p) => JSON.parse(readFileSync(join(dir, p), 'utf8'));
    const own = 'docs/agents/maintenance-reviews'; // B-227: a file each; the single one before them may still be there
    const files = [
      'docs/agents/maintenance-review.json',
      ...(existsSync(join(dir, own)) ? readdirSync(join(dir, own)).map((f) => `${own}/${f}`) : []),
    ];
    const recorded = new Set(
      files
        .filter((f) => existsSync(join(dir, f)))
        .flatMap((f) => read(f).outcomes)
        .map((row) => JSON.stringify(row)),
    );
    const rows = read(OUTCOMES);
    return rows.length > 0 && rows.every((row) => recorded.has(JSON.stringify(row)));
  } catch {
    return false; // a file that cannot be read
  }
}
/** The files and folders git ignores in a clean worktree that nothing rebuilds (local settings, notes): `git worktree
 * remove` deletes them without a word. Null when git does not answer. */
function ignoredFiles(dir) {
  const out = git(dir, 'status', '--porcelain', '--ignored=matching', '--untracked-files=all', '-z');
  if (out === null) return null;
  const paths = out
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(3));
  return paths.filter(
    (p) =>
      !rebuilt(dir, p) &&
      !(p === OUTCOMES && outcomesRecorded(dir)) &&
      !(p.endsWith('/') && !readdirSync(join(dir, p)).length),
  );
}

/** The tracked files whose changes git status hides (`git update-index --assume-unchanged` or `--skip-worktree`; not the
 * files a sparse checkout leaves out). Null when git does not answer. */
function hiddenFiles(dir) {
  const out = git(dir, 'ls-files', '-v', '-z');
  if (out === null) return null;
  const marked = out.split('\0').filter((entry) => /^[a-zS] /.test(entry));
  return marked.map((entry) => entry.slice(2)).filter((p) => existsSync(join(dir, p)));
}

// A commit made in a worktree, by its HEAD log's message; what a rebase writes is not one, its originals are.
const MADE = /^(?:commit|cherry-pick|revert|am)\b/;
/** B-224: the commits made in this worktree that only its own HEAD log names, `git worktree remove` deleting that log:
 * made with HEAD detached, and on no branch, remote branch, tag or other ref that outlives it, nor in the log of a
 * branch it was on. One that `git commit --amend` replaced does not count. Null when git does not answer. */
export function onlyNamedHere(dir) {
  const log = (name) =>
    git(dir, 'reflog', 'show', '--format=%H %gs', name, '--')
      ?.split('\n')
      .filter(Boolean)
      .map((entry) => [entry.slice(0, entry.indexOf(' ')), entry.slice(entry.indexOf(' ') + 1)]);
  const own = log('HEAD');
  if (!own) return null;
  const made = own.filter(([, message], k) => MADE.test(message) && !own[k - 1]?.[1].startsWith('commit (amend)'));
  if (!made.length) return [];
  const commits = [...new Set(made.map(([commit]) => commit))];
  const ownRefs = ['bisect', 'worktree', 'rewritten'].map((kind) => `--exclude=refs/${kind}/*`); // deleted with it
  const unheld = git(dir, 'rev-list', '--ignore-missing', ...commits, '--not', ...ownRefs, '--glob=refs/*');
  if (unheld === null) return null;
  if (!unheld) return [];
  const branches = new Set(
    own.flatMap(([, message]) => /^checkout: moving from (\S+) to (\S+)$/.exec(message)?.slice(1) ?? []),
  );
  branches.add(git(dir, 'symbolic-ref', '--quiet', '--short', 'HEAD') ?? '');
  const logged = new Set(
    [...branches].filter(Boolean).flatMap((b) => log(`refs/heads/${b}`)?.map(([commit]) => commit) ?? []),
  );
  const lost = new Set(unheld.split('\n'));
  return commits.filter((commit) => lost.has(commit) && !logged.has(commit));
}

// Why a landed worktree still stays, `git worktree remove` deleting what it holds without a word; null when nothing.
function holds(w) {
  const some = (files) => files.slice(0, 5).join(', ') + (files.length > 5 ? ` and ${files.length - 5} more` : '');
  const hidden = hiddenFiles(w.path);
  const ignored = ignoredFiles(w.path);
  if (!hidden || !ignored) return 'merged, but its hidden or ignored files cannot be read';
  if (hidden.length) return `merged, but git is told to ignore changes in: ${some(hidden)}`;
  const lost = onlyNamedHere(w.path);
  if (!lost) return 'merged, but its log cannot be read';
  if (lost.length)
    return `merged, but only its own log names the commit ${some(lost.map((c) => c.slice(0, 9)))} (give it a branch, or remove the worktree by hand)`;
  return ignored.length ? `merged, but it holds ignored files: ${some(ignored)}` : null;
}

/** Judge each worktree and, with apply, act: { path, branch, installs, kb, state, action }. db: the job runner's
 * database, read only, for its coding jobs' state (none: a job's commits alone decide); probe: the process list
 * (processFiles; a test on a system with neither lsof nor /proc passes its own). */
export function sweep(cwd, { apply = false, idle = 30, now = Date.now(), db, probe = processFiles } = {}) {
  const all = list(cwd);
  const root = all.find((w) => w.primary)?.path ?? real(cwd);
  const main = defaultBranch(root);
  const tip = git(root, 'rev-parse', '--verify', '--quiet', `origin/${main}`);
  const jobs = jobStates(db, now);
  try {
    return judge(all, { root, main, tip, db, jobs, apply, idle, now, probe });
  } finally {
    jobs?.close();
  }
}

function judge(all, { root, main, tip, db, jobs, apply, idle, now, probe }) {
  const files = probe();
  return all.map((w) => {
    const keep = (state) => ({ ...w, state, action: 'kept' });
    if (w.primary) return keep('primary checkout');
    if (w.locked) return keep('locked');
    const inside = processUsing(files, w.path);
    if (inside === null)
      return keep('processes cannot be checked (no whole list from lsof or /proc, or a path that cannot be compared)');
    if (inside) return keep(`process ${inside.pid} uses it`);
    // Review of #551: the first scan can be minutes old by the time this worktree's turn comes; look again.
    const stillFree = () => processUsing(probe(), w.path) === undefined;
    if (git(w.path, 'status', '--porcelain', '--untracked-files=all') !== '') return keep('uncommitted changes');
    if (!git(w.path, 'branch', '-r', '--contains', 'HEAD')) return keep('commits not pushed');
    const minutes = Math.floor((now - lastTouched(w)) / 60000);
    if (minutes < idle) return keep(`active ${minutes} min ago`);
    const id = jobId(root, w);
    // Why the job database keeps this worktree; null when it does not.
    const active = () => {
      if (!id || !db) return null;
      try {
        return jobs.state(id) === 'active' ? 'the job database shows the job active or resuming' : null;
      } catch {
        return `the job database ${db} cannot be read`; // not opened (jobs is null), or it failed since
      }
    };
    // Why it is not removed, said with whatever is done instead.
    const job = tip && id && w.detached;
    const why = active() || (job ? jobUnmerged(root, w, main, tip, id) : unmerged(root, w, main, tip)) || holds(w);
    if (!why) {
      if (!apply) return { ...w, state: 'merged', action: 'would remove' };
      if (!stillFree()) return keep('a process started using it');
      const since = active();
      if (since) return keep(since);
      const r = spawnSync('git', ['-C', root, '-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', w.path], {
        encoding: 'utf8',
      });
      return { ...w, state: 'merged', action: r.status === 0 ? 'removed' : `not removed: ${r.stderr.trim()}` };
    }
    if (!w.installs.length) return keep(why);
    const idleState = `idle ${minutes} min, ${why}`;
    if (!apply) return { ...w, state: idleState, action: 'would free' };
    if (!stillFree()) return keep('a process started using it');
    for (const p of w.installs) rmSync(join(w.path, p), { recursive: true, force: true });
    return { ...w, state: idleState, action: 'freed' };
  });
}

/** B-200-T01: worktreeSweep.jobsDatabase from .harness.json, a leading ~/ as the home folder, a relative path from
 * the repository; undefined when unset; throws on an invalid setting. */
function jobsDatabase(root) {
  const path = readStamp(root).worktreeSweep?.jobsDatabase;
  if (path === undefined) return undefined;
  if (typeof path !== 'string' || !path)
    throw Error(
      `worktreeSweep.jobsDatabase in .harness.json is the path of the job runner's database; found ${JSON.stringify(path)}`,
    );
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(root, path);
}

function readStamp(root) {
  try {
    return JSON.parse(readFileSync(join(root, '.harness.json'), 'utf8'));
  } catch {
    return {}; // no stamp: the defaults
  }
}

/** Free space against disk.minFreeGB: { ok, freeGB, minGB, message }; throws on an invalid setting. */
export function diskCheck(root) {
  const stamp = readStamp(root);
  const minGB = stamp.disk?.minFreeGB === undefined ? 10 : stamp.disk.minFreeGB;
  if (typeof minGB !== 'number' || !(minGB >= 0))
    throw Error(
      `disk.minFreeGB in .harness.json is a number of GB, 0 or more (0 turns the guard off); found ${JSON.stringify(minGB)}`,
    );
  const { bavail, bsize } = statfsSync(root);
  const freeGB = (bavail * bsize) / 1024 ** 3;
  const ok = minGB === 0 || freeGB >= minGB;
  return {
    ok,
    freeGB,
    minGB,
    message: ok
      ? `${freeGB.toFixed(1)} GB free (disk.minFreeGB ${minGB}).`
      : `${freeGB.toFixed(1)} GB free, below disk.minFreeGB ${minGB} GB: free idle installs first with npm run worktree:sweep (node tools/worktree-sweep.mjs; a dry run, then --apply), then start again.`,
  };
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--check-disk') {
    try {
      const d = diskCheck(git(process.cwd(), 'rev-parse', '--show-toplevel') ?? process.cwd());
      (d.ok ? console.log : console.error)(d.message);
      process.exit(d.ok ? 0 : 1);
    } catch (e) {
      console.error(e.message);
      process.exit(2);
    }
  }
  let apply = false,
    idle = 30;
  try {
    for (let i = 0; i < args.length; i++) {
      if (args[i] === '--apply') apply = true;
      else if (args[i] === '--idle') {
        const v = args[++i];
        idle = Number(v);
        if (!/^\d+$/.test(v ?? '')) throw Error('--idle takes whole minutes (0 or more)');
      } else throw Error(`unknown option ${args[i]}: use [--apply] [--idle N] or --check-disk`);
    }
  } catch (e) {
    console.error(`worktree-sweep: ${e.message}`);
    process.exit(2);
  }
  let db;
  try {
    db = jobsDatabase(git(process.cwd(), 'rev-parse', '--show-toplevel') ?? process.cwd());
  } catch (e) {
    console.error(`worktree-sweep: ${e.message}`);
    process.exit(2);
  }
  const rows = sweep(process.cwd(), { apply, idle, db });
  let total = 0;
  for (const w of rows) {
    total += w.kb ?? 0;
    console.log(
      `${w.path}  [${w.branch ?? 'detached'}]  ${human(w.kb)}${w.installs.length ? ` (${w.installs.join(', ')})` : ''}  ${w.state}: ${w.action}`,
    );
  }
  console.log(`${rows.length} worktree(s), ${human(total)} of installs and build output.`);
  if (!apply && rows.some((w) => w.action.startsWith('would')))
    console.log('Dry run: nothing changed. Run again with --apply to act.');
}
