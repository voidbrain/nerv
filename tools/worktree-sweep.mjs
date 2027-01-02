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
// removed, except (B-200-T01) a coding job's as a job runner makes it (`job-<id>` in tools/job-folder.mjs's folders, detached, its
// branch coding/<id>) whose branch has a commit the job made there, all its commits on the default branch, and which
// the job runner's database (worktreeSweep.jobsDatabase in .harness.json, a SQLite file opened read only; optional)
// does not show running, interrupted or able to resume; a job with no commits of its own may still resume, so it
// stays, until that database says it finished and its last run is two days old (F-173-T07). A dry run (the default) only says what it would do. It never touches the primary checkout, a locked worktree,
// a dirty or unpushed one, or one a process uses (lsof, else /proc; when neither gives a whole list, none is touched),
// and checks the processes again just before it acts. B-235: nor one that another worktree links to (a link
// down to two folders below its top, or of a package in its node_modules). A link from outside the repository's
// worktrees is not seen: `git worktree lock` keeps the worktree it leads to. One that cannot be judged, since it went
// away meanwhile say, stays with the reason while the sweep goes on.
// F-151-T03: then, on a Mac, it removes the leftovers on a fixed list (sweepLeftovers) and nothing else outside the
// worktrees: Chrome's three kinds, off until .harness.json has worktreeSweep.chromeLeftovers, and the empty test folders
// its worktreeSweep.leftovers names ({ start, madeBy, hours }).
// F-147-T03: `--check-disk` (and diskCheck, which deps:install runs first) refuses heavy work below disk.minFreeGB of
// free space (.harness.json, default 10; 0 turns it off): exit 1 below it, 2 on an invalid setting.
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statfsSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jobFolders, readStamp } from './job-folder.mjs';

const INSTALLS = ['node_modules', 'dist', join('.angular', 'cache')];
const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); // B-188
  if (r.error?.code === 'ENOBUFS') throw Error(`git ${args.join(' ')}: the output is over 256 MiB, too large to read`);
  return r.status === 0 ? r.stdout.trim() : null;
};
// As the disk spells it: where letter case does not count, a path typed in another case is the same folder (B-235).
const real = (p) => {
  try {
    return realpathSync.native(p);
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

/** The installs and build output a worktree holds that git ignores (a tracked dist is source, never an install). A link
 * to another folder's, or what stands behind a linked .angular, is not its own (B-235). */
export function installs(dir) {
  const bases = [''];
  for (const d of readdirSync(dir, { withFileTypes: true }))
    if (d.isDirectory() && !d.name.startsWith('.') && !INSTALLS.includes(d.name)) bases.push(d.name);
  const folder = (p) => lstatSync(join(dir, p), { throwIfNoEntry: false })?.isDirectory() === true;
  const found = bases
    .flatMap((b) => INSTALLS.map((i) => join(b, i)))
    .filter((p) => folder(p) && (basename(p) !== 'cache' || folder(dirname(p))));
  if (!found.length) return [];
  const r = spawnSync('git', ['-C', dir, 'check-ignore', ...found], { encoding: 'utf8' });
  const ignored = new Set(r.stdout.split('\n').filter(Boolean));
  return found.filter((p) => ignored.has(p));
}

const gone = (e) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes(e.code);
/** B-235: the links a worktree holds: down to two folders below its top, and in each node_modules the packages. What is
 * not there holds none; throws when a folder cannot be read. */
function links(dir, depth = 0) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if (gone(e)) return [];
    throw e;
  }
  const inInstall = /(?:^|[\\/])node_modules(?:[\\/]@[^\\/]+)?$/.test(dir);
  return entries.flatMap((d) => {
    const at = join(dir, d.name);
    if (d.isSymbolicLink()) return [at];
    const down = inInstall
      ? d.name.startsWith('@')
      : INSTALLS.includes(d.name) || d.name === '.angular' || (depth < 2 && !d.name.startsWith('.'));
    return d.isDirectory() && down && d.name !== 'dist' ? links(at, depth + 1) : [];
  });
}
/** B-235: every link in the repository's worktrees: { by, at }, or { by, error } for one that cannot be
 * read, since it may hold any link. */
function allLinks(root) {
  return worktrees(root)
    .filter((w) => !w.bare)
    .flatMap(({ path }) => {
      try {
        return links(path).map((at) => ({ by: path, at }));
      } catch (e) {
        return [{ by: path, error: e.message }];
      }
    });
}
// A folder by its device and number on the disk, whatever its spelling.
const folderId = (path) => {
  const { dev, ino } = statSync(path, { bigint: true });
  return `${dev}:${ino}`;
};
/** B-235: why the folders `held` of the worktree `dir` stay, by the links of the others: one that leads into such a
 * folder, or to a folder of the worktree around it. Null when none does. */
function heldBy(all, dir, held) {
  const upTo = (path, top) => (path === top || path === dirname(path) ? [path] : [path, ...upTo(dirname(path), top)]);
  const inside = new Set(held.map(folderId));
  const around = new Set(held.flatMap((p) => upTo(p, dir)).map(folderId));
  for (const { by, at, error } of all) {
    if (by === dir) continue;
    if (error) return `whether ${by} links to it cannot be read (${error})`;
    try {
      statSync(at);
      // The place the link names, itself perhaps a link, and where that ends.
      for (const target of [resolve(dirname(at), readlinkSync(at)), real(at)])
        if (around.has(folderId(target)) || upTo(target).some((up) => inside.has(folderId(up))))
          return `${by} links to its ${relative(dir, join(real(dirname(target)), basename(target))) || 'folder'}`;
    } catch (e) {
      if (!gone(e)) return `whether ${by} links to it cannot be read (${e.message})`;
    }
  }
  return null;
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
      try {
        const paths = installs(w.path);
        return { ...w, installs: paths, kb: sizes ? kilobytes(w.path, paths) : null };
      } catch (e) {
        return { ...w, installs: [], kb: null, unread: e.message }; // it went away during the scan
      }
    });
}

// B-211: outside a UTF-8 locale lsof writes each byte of a non-ASCII letter as \xNN; and an accent may be stored as a
// letter of its own, so both sides are compared in the composed form too.
const lsofName = (name) =>
  name
    .replace(/(?:\\x[0-9a-f]{2})+/gi, (bytes) => Buffer.from(bytes.replaceAll('\\x', ''), 'hex').toString('utf8'))
    .normalize();

/** Every process's working folder and open files ({ pid, path, id: device and number on the disk, when told }): lsof (-n -P: no name lookups, so it is quick), or
 * /proc where lsof is not installed; null when there is no whole list: lsof failed, was stopped or took longer than
 * timeout (ms), or this process itself is not in it (review of #681). */
export function processFiles({ timeout = 60_000 } = {}) {
  const r = spawnSync('lsof', ['-w', '-n', '-P', '-FpDin'], {
    encoding: 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    timeout,
    killSignal: 'SIGKILL',
  });
  const out = [];
  if (r.error?.code !== 'ENOENT') {
    if (r.error || r.status !== 0) return null;
    let pid, device, number;
    for (const line of r.stdout.split('\n')) {
      const [field, value] = [line[0], line.slice(1)];
      if (field === 'p') pid = Number(value);
      if (field === 'p' || field === 'f') device = number = undefined;
      else if (field === 'D') device = /^0x[0-9a-f]+$/i.test(value) ? BigInt(value) : undefined;
      else if (field === 'i') number = value;
      else if (field === 'n' && value[0] === '/')
        out.push({ pid, path: lsofName(value), id: device && number ? `${device}:${number}` : undefined });
    }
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
// F-173-T07: a finished job that made no commit (a closing check, a review) keeps its folder this long after its last
// run ended. After that nobody can ask that job for a change; a new job starts from the default branch.
const NO_COMMIT_MS = 2 * 24 * 60 * 60 * 1000;
/** B-200-T01: a job runner's coding jobs as its database sees them, the contract in parallel-work.md ("Free the lane's
 * disk"): tables queue_jobs(job_id, state) and eva_jobs(id, state, started, ended?), a job's runs coding-<id>, then
 * coding-<id>-c, -p or -r and 4 hex; queue_jobs may have reset_at. A job id gives 'active' (a queue job running or
 * interrupted, or failed with a reset_at less than a day past (a usage limit: it resumes), or its last run failed or
 * timed out in the last 8 days, or in any state but completed, cancelled, not_started or reconciled), 'finished' or
 * undefined (not in the database). Null when the database is missing
 * or cannot be read (the sweep then keeps every job worktree); nothing is ever written. */
function jobStates(path, now) {
  if (!path || !existsSync(path)) return null;
  let db;
  const ownRuns = (all, id) => {
    // A job's runs are coding-<id>, then coding-<id>-c<4 hex> (a continuation), -p<4 hex> (a restart after an
    // install), -r<4 hex> (a resume) and -l<4 hex> (going on after a usage limit).
    const run = `coding-${id}`;
    return all.filter(
      (r) => r.id === run || (r.id.startsWith(run) && /^-[cprl][0-9a-f]{4}$/.test(r.id.slice(run.length))),
    );
  };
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
    const ends = db.prepare("SELECT 1 FROM pragma_table_info('eva_jobs') WHERE name = 'ended'").get();
    const runs = db.prepare(
      `SELECT id, state, started, ${ends ? 'ended' : 'NULL'} AS ended FROM eva_jobs WHERE id LIKE 'coding-%' ORDER BY started`,
    );
    return {
      state(id) {
        const queued = queue.all(id);
        const own = ownRuns(runs.all(), id);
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
        if (own.some((r) => r.state === 'running' || r.state === 'uncertain')) return 'active';
        const last = own.at(-1);
        if (!last || ['completed', 'cancelled', 'not_started', 'reconciled'].includes(last.state)) return 'finished';
        const stopped = last.state === 'failed' || last.state === 'timed_out';
        return stopped && Date.parse(last.started) + FAILED_RUN_MS <= now ? 'finished' : 'active';
      },
      /** F-173-T07: finished, and every run of it ended long enough ago (one without an end time: started, and a day more). */
      over(id) {
        const own = ownRuns(runs.all(), id);
        const end = (r) => Date.parse(r.ended ?? '') || Date.parse(r.started) + 24 * 60 * 60 * 1000;
        return this.state(id) === 'finished' && !!own.length && own.every((r) => end(r) + NO_COMMIT_MS <= now);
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

// B-200-T01: the id a worktree's name gives, `job-<id>` wherever it stands (the setting can change while a job runs);
// null for any other. The job database is asked about each. inFolders: it stands in a job folder too (real paths).
const jobId = (w) => /^job-(.+)$/s.exec(basename(w.path))?.[1] ?? null;
const inFolders = (root) => {
  const folders = jobFolders(root).map(real);
  return (w) => folders.includes(dirname(w.path));
};

// B-200-T01: why a detached coding job's worktree is not merged; null when it is. A job runner points a job's HEAD at
// its branch tip before every run, so a job that never committed has its head on the default branch too, and may still
// resume (`worktree add -b` again). Merged only when the job made a commit itself (a `commit` entry in this worktree's
// HEAD log or the branch's log, for a commit its branch still has: a fast-forward, reset, `branch -f` or update-ref to
// another's commit never counts), and the branch tip and the worktree's head are on the default branch.
function jobUnmerged(root, w, main, tip, id, over) {
  const ref = `refs/heads/coding/${id}`;
  const head = git(root, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (!head) return `no branch coding/${id}`;
  const log = (dir, name) => (git(dir, 'reflog', 'show', '--format=%H %gs', name) ?? '').split('\n');
  const made = [...log(w.path, 'HEAD'), ...log(root, ref)].filter((e) => AUTHORED.test(e.slice(e.indexOf(' ') + 1)));
  if (!made.some((e) => ancestor(root, e.split(' ')[0], head)) && !over)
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
  const inFolder = inFolders(root);
  const files = probe();
  const linked = allLinks(root);
  // B-235: a worktree can change or go away during a scan of minutes; that never stops the sweep of the others.
  return all.map((w) => {
    try {
      return judgeOne(w);
    } catch (e) {
      return { ...w, state: `cannot be judged: ${e.message}`, action: 'kept' };
    }
  });

  function judgeOne(w) {
    const keep = (state) => ({ ...w, state, action: 'kept' });
    if (w.unread) return keep(`cannot be judged: ${w.unread}`);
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
    const id = jobId(w);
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
    const job = tip && id && w.detached && inFolder(w);
    const why =
      active() ||
      (job ? jobUnmerged(root, w, main, tip, id, !!jobs?.over(id)) : unmerged(root, w, main, tip)) ||
      holds(w);
    if (!why) {
      const used = heldBy(linked, w.path, [w.path]);
      if (used) return keep(used);
      if (!apply) return { ...w, state: 'merged', action: 'would remove' };
      if (!stillFree()) return keep('a process started using it');
      const since = active();
      if (since) return keep(since);
      const now = heldBy(allLinks(root), w.path, [w.path]);
      if (now) return keep(now);
      const r = spawnSync('git', ['-C', root, '-c', 'status.showUntrackedFiles=all', 'worktree', 'remove', w.path], {
        encoding: 'utf8',
      });
      return { ...w, state: 'merged', action: r.status === 0 ? 'removed' : `not removed: ${r.stderr.trim()}` };
    }
    if (!w.installs.length) return keep(why);
    const held = w.installs.map((p) => join(w.path, p));
    const used = heldBy(linked, w.path, held);
    if (used) return keep(used);
    const idleState = `idle ${minutes} min, ${why}`;
    if (!apply) return { ...w, state: idleState, action: 'would free' };
    if (!stillFree()) return keep('a process started using it');
    const since = heldBy(allLinks(root), w.path, held);
    if (since) return keep(since);
    try {
      for (const p of w.installs) rmSync(join(w.path, p), { recursive: true, force: true });
    } catch (e) {
      return { ...w, state: idleState, action: `not wholly freed: ${e.message}` };
    }
    return { ...w, state: idleState, action: 'freed' };
  }
}

/** B-200-T01: worktreeSweep.jobsDatabase from .harness.json, a leading ~/ as the home folder, a relative path
 * from the repository; unset: the usual place, when it is there; throws on an invalid setting. */
function jobsDatabase(root) {
  const path = readStamp(root).worktreeSweep?.jobsDatabase;
  if (path === undefined) return [join(homedir(), '.nerv/nerv.sqlite')].find(existsSync);
  if (typeof path !== 'string' || !path)
    throw Error(
      `worktreeSweep.jobsDatabase in .harness.json is the path of the job runner's database; found ${JSON.stringify(path)}`,
    );
  return path.startsWith('~/') ? join(homedir(), path.slice(2)) : resolve(root, path);
}

const HOUR_MS = 3_600_000;
// Chrome's own leftovers, in this order. Who started that Chrome, a test or the owner, cannot be told.
const CHROME = "Chrome's own; a test's or the owner's, which cannot be told apart";
const chromeEntry = (start, what, holds, more = {}) => ({
  start,
  whose: `${CHROME}: ${what}`,
  hours: 24,
  holds,
  ...more,
});
const CHROME_LEFTOVERS = [
  chromeEntry('com.google.Chrome.', 'its socket', { SingletonSocket: 'isSocket', SingletonCookie: 'isSymbolicLink' }),
  chromeEntry('com.google.Chrome.chrome_chrome_url_fetcher_.', 'a download, empty', {}),
  chromeEntry(
    'code_sign_clone.',
    'a copy of itself, its size an upper bound since it shares blocks with the installed app',
    { 'Google Chrome.app.bundle': 'isDirectory' },
    { copies: true },
  ),
];

/** F-151-T03: the fixed list a project's .harness.json (its content) turns on; throws on an invalid one. */
export function leftoverEntries(stamp) {
  const { chromeLeftovers = false, leftovers = [] } = stamp.worktreeSweep ?? {};
  if (typeof chromeLeftovers !== 'boolean')
    throw Error('worktreeSweep.chromeLeftovers in .harness.json is true or false');
  if (!Array.isArray(leftovers)) throw Error('worktreeSweep.leftovers in .harness.json is a list');
  const own = leftovers.map((entry) => {
    const { start, madeBy, hours } = entry ?? {};
    if (typeof start !== 'string' || !/^(?=.{8})[A-Za-z0-9]{3,}(?:[-_.][A-Za-z0-9]+)+[-.]$/.test(start))
      throw Error(
        `worktreeSweep.leftovers: "start" is the exact start of the folder's name, 8 letters or more: the project's name and one more word, such as "app-photos-", with "-", "_" or "." between them and "-" or "." at the end; found ${JSON.stringify(start)}`,
      );
    // com.apple., org.mozilla. and the like, and Chrome's own, which only chromeLeftovers turns on.
    if (/^(?:[a-z]{2,4}|info|app)\.|^[^.]+\.[^.]+\.|^code_sign_clone/i.test(start))
      throw Error(`worktreeSweep.leftovers: ${start} is how another program names its folders, not the project`);
    if (typeof madeBy !== 'string' || !madeBy.trim())
      throw Error(`worktreeSweep.leftovers: ${start} needs "madeBy", the project's file that makes these folders`);
    if (typeof hours !== 'number' || !(hours >= 24) || !Number.isFinite(hours))
      throw Error(`worktreeSweep.leftovers: ${start} needs "hours", 24 or more; found ${JSON.stringify(hours)}`);
    return { start, whose: `made by ${madeBy}`, hours, holds: {} };
  });
  return [...(chromeLeftovers ? CHROME_LEFTOVERS : []), ...own];
}

/** A real path as a process list may have it: lsof names a socket as it was bound, on a Mac often without /private. */
export const spellings = (path) => [path, path.replace(/^\/private(?=\/)/, '')];

/** This user's temporary folder as macOS names it, never TMPDIR; null without an answer. */
function userTemp() {
  const r = spawnSync('getconf', ['DARWIN_USER_TEMP_DIR'], { encoding: 'utf8' });
  const path = r.status === 0 ? r.stdout.trim() : '';
  return path.startsWith('/') && existsSync(path) ? path : null;
}

const lookAt = (path) => lstatSync(path, { bigint: true });
const idOf = ({ dev, ino }) => `${dev}:${ino}`;
/** What is in a folder, itself first: { path, stat }, nothing followed. */
function contents(path) {
  const stat = lookAt(path);
  const inside = stat.isDirectory() ? readdirSync(path).flatMap((name) => contents(join(path, name))) : [];
  return [{ path, stat }, ...inside];
}
/** Why a folder on the list stays, by itself; when it may go, its contents. */
function judgeLeftover(path, entry, uid, now) {
  const stat = lookAt(path);
  if (!stat.isDirectory() || stat.uid !== BigInt(uid ?? -1)) return { why: 'not a folder of ours' };
  const other = readdirSync(path).some((name) => {
    const kind = Object.hasOwn(entry.holds, name) && entry.holds[name];
    return !kind || !lookAt(join(path, name))[kind]();
  });
  if (other) return { why: 'other content' };
  const all = contents(path);
  // The modification time: a new copy of Chrome renews the change time of the file the old ones share with it.
  if (all.some((f) => now - Number(f.stat.mtimeMs) < entry.hours * HOUR_MS)) return { why: 'too new' };
  return { all };
}
/** Why a folder may not go now that the processes are read: it, or the folder it is in, is not the one looked at, or it
 * would no longer pass. A change after this look, in the instant before the removal, Node cannot shut out. */
function changed({ path, all }, entry, parent, uid, now) {
  if (real(parent) !== parent || idOf(lookAt(path)) !== idOf(all[0].stat)) return 'changed meanwhile';
  return judgeLeftover(path, entry, uid, now).why;
}
/** Why the processes keep a folder; undefined when they do not. Of a file with several names lsof tells only one, so
 * files are also compared by their number on the disk: Chrome's copies share the program with the installed one. */
function usedBy(running, { path, all }, entry, spelt) {
  const used = spelt(path).map((p) => processUsing(running.files, p));
  if (used.includes(null) || (entry.copies && !running.ids.size)) return 'the processes cannot be read';
  if (used.some(Boolean)) return 'in use';
  if (all.some((f) => f.stat.isFile() && running.ids.has(idOf(f.stat)))) return SAME_FILE;
  return undefined;
}
const SAME_FILE = 'Chrome is running from the same file';
/** Runs `act`; what is gone meanwhile is no error: false. */
function unlessGone(act) {
  try {
    act();
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}
/** Removes a copy of Chrome: no link is followed, no mode or owner changed. */
function removeTree(path) {
  if (!lstatSync(path).isDirectory()) throw Error('is no longer a folder');
  for (const name of readdirSync(path)) {
    const at = join(path, name);
    unlessGone(() => (lstatSync(at).isDirectory() ? removeTree(at) : unlinkSync(at)));
  }
  rmdirSync(path);
}
function removeLeftover(path, entry) {
  if (entry.copies) return removeTree(path);
  for (const name of Object.keys(entry.holds)) unlessGone(() => unlinkSync(join(path, name)));
  rmdirSync(path);
}

// 28,000 folders with a process list each would take 3 hours, and a job runner may stop the sweep after 30 minutes.
const LIMITS = { batch: 500, copies: 50, removed: 20_000, minutes: 15 };
const nightOf = (now) => {
  const d = new Date(now);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / (24 * HOUR_MS);
};
const stateFile = () =>
  join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'project-harness', 'sweep.json');

/**
 * F-151-T03: removes the leftovers of `entries` in the user's temporary folder, in batches, each said (`say`) as soon as
 * it is done. A folder goes only when it is this user's, a real one named by its entry's start and six letters or
 * digits, holds only what the entry allows, has nothing newer than the entry's hours, and no process uses it. Gives, for
 * each entry, { name, removed, kb, stay (reason: how many), refused, left, notReached (nights in a row),
 * notLookedAt (why) }. Without apply nothing is removed or written. The system, its folder, process list and clock are
 * passed in by the tests. NERV reads the report's forms (nerv:B-559-T02): "<start>*: N removed" for a batch, then
 * "<start>* (whose): " with "not reached, N nights in a row", "not looked at: <why>" or "; N refused: ".
 */
export function sweepLeftovers({
  entries,
  apply = false,
  temp = userTemp(),
  platform = process.platform,
  uid = process.getuid?.(),
  now = Date.now(),
  probe = processFiles,
  elapsed = () => process.uptime() * 1000,
  spellings: spelt = spellings,
  state = stateFile(),
  limits = LIMITS,
  say = () => {},
}) {
  if (!entries.length) return [];
  if (platform !== 'darwin') return (say('Leftovers: only on a Mac; none looked at.'), []);
  const top = temp && real(temp);
  const verb = apply ? 'removed' : 'would be removed';
  let total = 0;
  const rows = entries.map((entry) => {
    const parent = !top ? '' : entry.copies ? join(dirname(top), 'X', 'com.google.Chrome.code_sign_clone') : top;
    const row = {
      name: entry.start,
      whose: entry.whose,
      removed: 0,
      kb: 0,
      stay: {},
      refused: [],
      left: 0,
      notReached: 0,
    };
    const stays = (why) => (row.stay[why] = (row.stay[why] ?? 0) + 1);
    let names = [];
    if (!top) row.notLookedAt = 'the system does not name the temporary folder';
    else
      try {
        const stat = lstatSync(parent);
        if (stat.isSymbolicLink() || real(parent) !== parent) row.notLookedAt = `${parent} is a link, or in one`;
        else if (!stat.isDirectory()) row.notLookedAt = `${parent} is no folder`;
        else names = readdirSync(parent);
      } catch (e) {
        row.notLookedAt = e.code === 'ENOENT' ? `${parent} is not there` : `${parent} cannot be read (${e.message})`;
      }
    const id = (name) => name.slice(entry.start.length);
    names = names.filter(
      (n) => n.startsWith(entry.start) && /^[A-Za-z0-9]{6}$/.test(id(n)) && !/^[a-z]{6}$/.test(id(n)),
    );
    const size = entry.copies ? limits.copies : limits.batch;
    const files = new Map(); // by number on the disk: a file with several names counts once, when all of them go
    let at = 0;
    for (; at < names.length && total < limits.removed && elapsed() < limits.minutes * 60_000; at += size) {
      const found = names.slice(at, at + size).flatMap((name) => {
        const path = join(parent, name);
        try {
          const { why, all } = judgeLeftover(path, entry, uid, now);
          if (!why) return [{ path, all }];
          stays(why);
        } catch (e) {
          if (!gone(e)) stays('cannot be read');
        }
        return [];
      });
      if (!found.length) continue;
      const list = probe();
      const running = {
        // A socket's path is told as it was bound, perhaps with // or /./ in it.
        files: list && list.map((f) => ({ ...f, path: normalize(f.path) })),
        ids: new Set(list?.map((f) => f.id).filter(Boolean)),
      };
      const before = row.removed;
      for (const { path, all } of found) {
        const used = usedBy(running, { path, all }, entry, spelt);
        if (used) stays(used);
        else {
          try {
            const why = changed({ path, all }, entry, parent, uid, now);
            if (why) {
              stays(why);
              continue;
            }
            if (apply && !unlessGone(() => removeLeftover(path, entry))) continue;
          } catch (e) {
            if (e.code !== 'ENOENT') row.refused.push({ path, error: e.message });
            continue;
          }
          row.removed++;
          for (const { stat } of all) {
            const file = files.get(idOf(stat)) ?? {
              names: 0,
              of: stat.isDirectory() ? 1 : Number(stat.nlink),
              kb: Number(stat.blocks) / 2,
            };
            files.set(idOf(stat), { ...file, names: file.names + 1 });
          }
        }
      }
      total += row.removed - before;
      if (row.removed > before) say(`${entry.start}*: ${row.removed - before} ${verb}`);
    }
    row.left = Math.max(0, names.length - at);
    row.notReached = at === 0 && names.length ? 1 : 0;
    row.kb = Math.round([...files.values()].reduce((sum, f) => sum + (f.names >= f.of ? f.kb : 0), 0));
    return row;
  });
  countNights(rows, { state, apply, night: nightOf(now) });
  for (const row of rows) say(leftoverLine(row, verb));
  return rows;
}

/** For how many nights in a row each entry was not reached; kept in the user's own state folder. */
function countNights(rows, { state, apply, night }) {
  let since = {};
  try {
    since = JSON.parse(readFileSync(state, 'utf8')).notReached ?? {};
  } catch {
    /* none yet, or not readable: counted anew */
  }
  const kept = { ...since };
  for (const row of rows) {
    if (!row.notReached) delete kept[row.name];
    else {
      const first = Number.isInteger(since[row.name]) && since[row.name] <= night ? since[row.name] : night;
      kept[row.name] = first;
      row.notReached = night - first + 1;
    }
  }
  if (!apply || JSON.stringify(kept) === JSON.stringify(since)) return;
  try {
    mkdirSync(dirname(state), { recursive: true });
    writeFileSync(`${state}.${process.pid}`, JSON.stringify({ notReached: kept }) + '\n');
    renameSync(`${state}.${process.pid}`, state);
  } catch (e) {
    for (const row of rows) if (row.notReached) row.refused.push({ path: state, error: e.message });
  }
}

function leftoverLine(row, verb) {
  const stay = Object.entries(row.stay);
  const about = `${row.name}* (${row.whose}): `;
  if (row.notLookedAt) return `${about}not looked at: ${row.notLookedAt}`;
  const nights = `${row.notReached} night${row.notReached === 1 ? '' : 's'} in a row`;
  return [
    `${about}${row.notReached ? `not reached, ${nights}` : `${row.removed} ${verb}, ${human(row.kb)}`}`,
    stay.length &&
      `${stay.reduce((n, [, m]) => n + m, 0)} stay: ${stay.map(([why, n]) => `${n} ${why === SAME_FILE ? 'kept: ' : ''}${why}`).join(', ')}`,
    row.left && `${row.left} left for the next night`,
    row.refused.length &&
      `${row.refused.length} refused: ${row.refused
        .slice(0, 5)
        .map((x) => `${x.path} (${x.error})`)
        .join(', ')}`,
  ]
    .filter(Boolean)
    .join('; ');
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

const UNKNOWN_JOBS = `\nJob folders, and no database that says which jobs ended: a finished job that never committed keeps its folder. Set worktreeSweep.jobsDatabase in .harness.json (docs/agents/parallel-work.md).`;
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
  let [apply, idle] = [false, 30];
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
  let db, entries, inFolder;
  try {
    const root = git(process.cwd(), 'rev-parse', '--show-toplevel') ?? process.cwd();
    db = jobsDatabase(root);
    entries = leftoverEntries(readStamp(root));
    inFolder = inFolders(worktrees(root)[0].path);
  } catch (e) {
    console.error(`worktree-sweep: ${e.message}`);
    process.exit(2);
  }
  const rows = sweep(process.cwd(), { apply, idle, db });
  const total = rows.reduce((n, w) => n + (w.kb ?? 0), 0);
  const lost = !db && rows.some((w) => jobId(w) && inFolder(w)); // F-173-T07
  for (const w of rows) {
    console.log(
      `${w.path}  [${w.branch ?? 'detached'}]  ${human(w.kb)}${w.installs.length ? ` (${w.installs.join(', ')})` : ''}  ${w.state}: ${w.action}`,
    );
  }
  console.log(`${rows.length} worktree(s), ${human(total)} of installs and build output.${lost ? UNKNOWN_JOBS : ''}`);
  if (!apply && rows.some((w) => w.action.startsWith('would')))
    console.log('Dry run: nothing changed. Run again with --apply to act.');
  sweepLeftovers({ entries, apply, say: console.log });
}
