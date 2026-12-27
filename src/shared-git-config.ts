/**
 * B-389, F-239-T02: the config in a repository's shared Git folder while coding jobs run there. An agent that is not
 * sandboxed could write a program into it that NERV's git then runs, so it is compared with what it was before the first
 * of the jobs that run, put back when one changed it, and NERV's git in the repository reads that copy
 * (`goodSharedConfig`, `goodGitFolder`), never the file as it stands. The copy is also kept in NERV's data until the last
 * job ends, for a restart and for NERV's other processes and threads. Plain TypeScript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/**
 * B-376: NERV never writes through a file in a Git folder of the job's, where the job may have left a link to a file
 * elsewhere: a new file of NERV's own (created exclusively) is renamed over the name, which replaces a link and
 * never follows it.
 */
export function replaceAdminFile(admin: string, name: string, data: string | Buffer, mode = 0o666): void {
  const own = join(admin, `${name}.nerv-${randomBytes(8).toString('hex')}`);
  writeFileSync(own, data, { flag: 'wx', mode });
  try {
    renameSync(own, join(admin, name));
  } catch (e) {
    rmSync(own, { force: true });
    throw e;
  }
}

const turns = new Map<string, Promise<unknown>>();
/** F-239-T02: what jobs of one repository do to its shared Git files, one after the other (`what`: which files). */
export function inTurn<T>(what: string, repo: string, fn: () => Promise<T>): Promise<T> {
  const key = `${what}:${repo}`;
  const mine = (turns.get(key) ?? Promise.resolve()).then(fn, fn);
  const over = mine.then(
    () => undefined,
    () => undefined,
  );
  turns.set(key, over);
  void over.then(() => turns.get(key) === over && turns.delete(key));
  return mine;
}

interface Watch {
  /** The config as it was when the first of the jobs that run now began, with the branch keys written since. */
  saved: Buffer;
  dataDir: string | undefined;
  jobs: Set<{ branch: string; changed: boolean }>;
}
/** By the repository's Git folder. */
const watches = new Map<string, Watch>();

/** NERV's data folders that this process or thread knows of; a copy that another one keeps is looked for there. */
const homes = new Set<string>();
export const keepsSharedConfigIn = (dataDir: string): void => void homes.add(dataDir);
export const sharedConfigHomes = (): string[] => [...homes];

/** Where the copy is kept; `dataDir` is NERV's data folder, outside every job's reach. */
function keptFiles(common: string, dataDir: string | undefined) {
  const dir = join(dataDir ?? join(common, 'nerv-runs'), 'shared-git-config');
  const id = createHash('sha256').update(common).digest('hex').slice(0, 16);
  return { dir, saved: `${id}.json`, before: `${id}.before`, folder: join(dir, `${id}.git`) };
}

interface Kept {
  saved: Buffer;
  branches: string[];
  /** The process whose jobs these are. */
  pid: number;
  dataDir: string | undefined;
}
function readKept(common: string, dataDir?: string): Kept | undefined {
  for (const home of dataDir !== undefined ? [dataDir] : homes.size ? homes : [undefined]) {
    const { dir, saved } = keptFiles(common, home);
    let text: string;
    try {
      text = readFileSync(join(dir, saved), 'utf8');
    } catch (e) {
      // Also when the last job has just ended in another process.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    const kept = JSON.parse(text) as { config: string; branches: string[]; pid: number };
    return { saved: Buffer.from(kept.config, 'base64'), branches: kept.branches, pid: kept.pid, dataDir: home };
  }
  return undefined;
}

function keep(common: string, dataDir: string | undefined, watch: Watch): void {
  const { dir, saved, before } = keptFiles(common, dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const branches = [...watch.jobs].map((j) => j.branch);
  replaceAdminFile(dir, before, watch.saved, 0o600);
  const kept = { config: watch.saved.toString('base64'), branches, pid: process.pid };
  replaceAdminFile(dir, saved, JSON.stringify(kept), 0o600);
}

/** The shared config that NERV's git for a job goes by: as it was before the jobs that run, or that a stop interrupted. */
export function goodSharedConfig(common: string, dataDir?: string): Buffer {
  return watches.get(common)?.saved ?? readKept(common, dataDir)?.saved ?? readFileSync(join(common, 'config'));
}

/** `config` as git reads it in another folder than `common`: a file it takes in is named from the config's own folder. */
export function movedConfig(config: Buffer, common: string, scratch: string): Buffer {
  if (!/include/i.test(config.toString('latin1'))) return config;
  const own = join(scratch, `include.nerv-${randomBytes(8).toString('hex')}`);
  writeFileSync(own, config, { flag: 'wx', mode: 0o600 });
  const git = (...args: string[]) =>
    execFileSync('git', ['config', '--file', own, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    for (const { key, value } of entriesOf(git('--no-includes', '--list', '--null')))
      if (/^include(?:if\..*)?\.path$/is.test(key) && value && !isAbsolute(value) && !value.startsWith('~'))
        git('--fixed-value', '--replace-all', key, join(common, value), value);
    return readFileSync(own);
  } finally {
    rmSync(own, { force: true });
  }
}

/** What a Git folder of NERV's own has for itself, or git must not follow from the repository's. */
const ITS_OWN = /^(?:config|config\.worktree|commondir|gitdir|nerv-runs|[A-Z_]*HEAD|.*\.lock|.*\.nerv-.*)$/;

/** Links all of the repository's Git folder in `own` but what `ITS_OWN` and `but` name, as `git-new-workdir` did. */
export function linkGitFolder(common: string, own: string, but?: RegExp): void {
  for (const name of new Set([...readdirSync(common), 'packed-refs'])) {
    if (ITS_OWN.test(name) || but?.test(name)) continue;
    try {
      symlinkSync(join(common, name), join(own, name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

/** What git or git-lfs makes in a Git folder when there is none yet. */
const MADE = /^(?:logs|lfs|rr-cache)$/;
/** What holds programs, settings or another repository: a job could have left it there. */
const NEVER = /^(?:hooks|info|modules|worktrees|branches|remotes)$/;

/**
 * A folder that git or a filter made in `own` for the first time (a log, a store) belongs to the repository. Out of a
 * leftover, which lay open for longer, comes only what git itself makes.
 */
export function giveFolders(own: string, common: string, leftover = false): void {
  const taken = (name: string) => (leftover ? MADE.test(name) : !ITS_OWN.test(name) && !NEVER.test(name));
  for (const entry of readdirSync(own, { withFileTypes: true }))
    if (entry.isDirectory() && taken(entry.name) && !existsSync(join(common, entry.name))) {
      const [from, to] = [join(own, entry.name), join(common, entry.name)];
      try {
        renameSync(from, to);
      } catch (e) {
        // NERV's data may be on another disk than the repository.
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
        cpSync(from, to, { recursive: true });
        rmSync(from, { recursive: true, force: true });
      }
    }
}

/** A short-lived folder of NERV's in `<common>/nerv-runs`, named with this process, so that a later one knows a leftover. */
export function runScratch(common: string, what: 'git' | 'config'): string {
  const runs = join(common, 'nerv-runs');
  mkdirSync(runs, { recursive: true });
  if (!lstatSync(runs).isDirectory()) throw new Error(`${runs} is not a folder.`);
  return mkdtempSync(join(runs, `${what}-${process.pid}-`));
}

/** Clears what a process that is gone left of `runScratch`; a trouble there never stops a job. */
function clearLeftovers(common: string): void {
  try {
    for (const name of readdirSync(join(common, 'nerv-runs'))) {
      const [, what, pid] = /^(git|config)-(\d+)-/.exec(name) ?? [];
      if (!what || alive(Number(pid))) continue;
      const left = join(common, 'nerv-runs', name);
      if (what === 'git' && lstatSync(left).isDirectory()) giveFolders(left, common, true);
      rmSync(left, { recursive: true, force: true });
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT')
      console.error(`${common}/nerv-runs was not cleared: ${e instanceof Error ? e.message : e}`);
  }
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

/**
 * The Git folder for NERV's own git and gh in the repository's checkout (its push, the solution order, a fetch) while a
 * copy of the config is kept: a folder in NERV's data with that config and the checkout's `HEAD`, the rest linked from
 * the repository's, its index, worktrees and hooks (the push guard) too. Undefined when no job runs or was interrupted:
 * git then reads the repository's own folder. It stays when the jobs have ended, for a git that still runs in it.
 * `lasting`: for a program that runs so long that a job may begin meanwhile: with no job, the config as it is now.
 */
export function goodGitFolder(gitDir: string, lasting?: { dataDir: string | undefined }): string | undefined {
  // No coding agent runs on Windows, and links need a right there that the owner may not have.
  if (process.platform === 'win32') return undefined;
  const common = realpathSync.native(gitDir);
  const kept =
    watches.get(common) ??
    readKept(common, lasting?.dataDir) ??
    (lasting && { saved: readFileSync(join(common, 'config')), dataDir: lasting.dataDir });
  if (!kept) return undefined;
  const { folder } = keptFiles(common, kept.dataDir);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // Git makes a worktree's data through the link, so there must be a folder at its end.
  mkdirSync(join(common, 'worktrees'), { recursive: true });
  giveFolders(folder, common);
  linkGitFolder(common, folder);
  const now = (name: string) => {
    try {
      return readFileSync(join(folder, name));
    } catch {
      return undefined;
    }
  };
  for (const [name, data] of [
    ['config', movedConfig(kept.saved, common, folder)],
    ['HEAD', readFileSync(join(common, 'HEAD'))],
  ] as const)
    if (!now(name)?.equals(data)) replaceAdminFile(folder, name, data, 0o600);
  return folder;
}

export interface ConfigEntry {
  key: string;
  value: string | undefined;
}

/** What git itself reads in a config file (two headers can share a line), never a parse of the lines. */
export async function configEntries(file: string): Promise<ConfigEntry[]> {
  const { stdout } = await run('git', ['config', '--file', file, '--no-includes', '--list', '--null'], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  return entriesOf(stdout);
}
const entriesOf = (list: string): ConfigEntry[] =>
  list
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf('\n');
      return at < 0 ? { key: entry, value: undefined } : { key: entry.slice(0, at), value: entry.slice(at + 1) };
    });

/**
 * B-432: branch tracking keys (`branch.<name>.remote`, `.merge`, …) are written by any other process using the
 * repository (`git worktree add -b`, `git push -u`) and run nothing: they are not the job's change and are kept.
 * B-432-T02: three branch keys steer a later plain `git push` or `git pull`, so a write of them is a change: pushRemote on
 * any branch (`git push -u` never writes it), remote and merge on the branch of a job that runs (`running`; another
 * process's `git push -u` writes them only for its own branch).
 */
function isBranchKey(e: ConfigEntry, running: readonly string[]): boolean {
  if (!e.key.toLowerCase().startsWith('branch.')) return false;
  const rest = e.key.slice('branch.'.length);
  const dot = rest.lastIndexOf('.');
  if (dot < 0) return true;
  const variable = rest.slice(dot + 1).toLowerCase();
  if (variable === 'pushremote') return false;
  return !((variable === 'remote' || variable === 'merge') && running.includes(rest.slice(0, dot)));
}

const others = (list: ConfigEntry[], running: readonly string[]) =>
  JSON.stringify(list.filter((e) => !isBranchKey(e, running)));

/** The words for the owner when the config is not the one of `kept`, that of before jobs which a stop interrupted. */
function changedSince(common: string, kept: Kept): string | undefined {
  const file = join(common, 'config');
  const isFile = lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
  if (isFile && readFileSync(file).equals(kept.saved)) return undefined;
  const { dir, saved, before } = keptFiles(common, kept.dataDir);
  try {
    const [was, is] = [join(dir, before), file].map((path) =>
      others(
        entriesOf(
          execFileSync('git', ['config', '--file', path, '--no-includes', '--list', '--null'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe'],
          }),
        ),
        kept.branches,
      ),
    );
    if (isFile && was === is) return undefined;
  } catch {
    // A config git cannot read is a change.
  }
  return (
    `The shared Git config of ${dirname(common)} is not the one of before a coding job that a stop interrupted. NERV cannot tell who changed it, so it starts no job, pushes and lands nothing there. ` +
    `Compare "${join(dir, before)}" (before) with "${file}" (now). To keep the one of now, delete "${join(dir, saved)}"; to go back, copy the first over the second.`
  );
}

/**
 * Why NERV writes nothing from the repository now: a stop interrupted its jobs and the config is another one since. It
 * may be the owner's change or a job's, so NERV neither undoes it nor goes by it, and the owner decides. Undefined when
 * a job runs, whose end settles it. NERV's reads go by the copy meanwhile.
 */
export function undecidedConfig(gitDir: string): string | undefined {
  const common = realpathSync.native(gitDir);
  if (watches.has(common)) return undefined;
  const kept = readKept(common);
  return kept && !alive(kept.pid) ? changedSince(common, kept) : undefined;
}

/**
 * Puts `saved` back when anything but branch keys changed, with the branch keys other processes added meanwhile. Returns
 * the config as compared or written, never read a second time, and what it replaced.
 */
async function putBack(
  common: string,
  saved: Buffer,
  running: readonly string[],
): Promise<{ config: Buffer; replaced?: Buffer | null }> {
  const file = join(common, 'config');
  // B-376: a config the job replaced with a link is replaced by renaming, never written through.
  const isFile = lstatSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
  const now = isFile ? readFileSync(file) : null;
  if (now?.equals(saved)) return { config: saved };
  const scratch = runScratch(common, 'config');
  const own = join(scratch, 'config');
  try {
    const entries = async (config: Buffer) => {
      writeFileSync(own, config);
      return configEntries(own).catch(() => undefined); // a config git cannot read is a change
    };
    const savedEntries = await entries(saved);
    const current = now && (await entries(now));
    if (current && savedEntries && others(current, running) === others(savedEntries, running)) return { config: now };
    const had = new Set(savedEntries?.filter((e) => isBranchKey(e, running)).map((e) => JSON.stringify(e)));
    const added = (current ?? []).filter((e) => isBranchKey(e, running) && !had.has(JSON.stringify(e)));
    writeFileSync(own, saved);
    for (const e of added) await run('git', ['config', '--file', own, '--add', e.key, e.value ?? 'true']);
    const config = added.length ? readFileSync(own) : saved;
    replaceAdminFile(common, 'config', config);
    return { config, replaced: now };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const CHANGED = "The job changed the repository's shared Git config; NERV put it back and failed the job.";
const CHANGED_BESIDE =
  "The repository's shared Git config was changed while this job ran beside another; NERV put it back and failed each job that ran meanwhile.";

/** One job's part in the shared config, from before its fetch to its end. */
export interface SharedConfigJob {
  /** Runs `fn` right after the config is put back, while no other job of NERV's touches it. */
  inTurn<T>(fn: () => Promise<T>): Promise<T>;
  /** The agent starts now: what changed before is not this job's. */
  began(): Promise<void>;
  /** Puts the config back; why the job fails when it was changed since the agent started, or null. */
  changed(): Promise<string | null>;
  /** The job is over; with the last one the copy goes. */
  leave(): Promise<void>;
}

/**
 * A job of `branch` joins those that run in the repository; it has the config put back first, so it saves no change. After
 * a stop it joins only when the config is the one of before it (`undecidedConfig`).
 */
export function joinSharedConfig(common: string, branch: string, dataDir?: string): Promise<SharedConfigJob> {
  const me = { branch, changed: false };
  /** Beside other jobs a change is not one job's for sure, so each job that runs meanwhile fails. */
  const settle = async (watch: Watch) => {
    const { config, replaced } = await putBack(
      common,
      watch.saved,
      [...watch.jobs].map((j) => j.branch),
    );
    if (replaced !== undefined) for (const j of watch.jobs) j.changed = true;
    return config;
  };
  return inTurn('config', common, async () => {
    clearLeftovers(common);
    let watch = watches.get(common);
    if (watch) watch.saved = await settle(watch);
    else {
      const kept = readKept(common, dataDir);
      const undecided = kept && changedSince(common, kept);
      if (undecided) throw new Error(undecided);
      const config = readFileSync(join(common, 'config'));
      watch = { saved: config, dataDir, jobs: new Set() };
    }
    watch.jobs.add(me);
    try {
      keep(common, dataDir, watch);
    } catch (e) {
      watch.jobs.delete(me);
      throw e;
    }
    watches.set(common, watch);
    const mine = watch;
    return {
      inTurn: (fn) =>
        inTurn('config', common, async () => {
          await settle(mine);
          return fn();
        }),
      began: () =>
        inTurn('config', common, async () => {
          await settle(mine);
          me.changed = false;
        }),
      changed: () =>
        inTurn('config', common, async () => {
          const alone = mine.jobs.size === 1 && !me.changed;
          await settle(mine);
          return me.changed ? (alone ? CHANGED : CHANGED_BESIDE) : null;
        }),
      leave: () =>
        inTurn('config', common, async () => {
          try {
            await settle(mine);
          } catch (e) {
            // The job has its result already: this is told beside it.
            console.error(`${common}/config was not compared at a job's end: ${e instanceof Error ? e.message : e}`);
          } finally {
            mine.jobs.delete(me);
            if (mine.jobs.size) keep(common, dataDir, mine);
            else {
              watches.delete(common);
              const { dir, saved, before } = keptFiles(common, dataDir);
              for (const name of [saved, before]) rmSync(join(dir, name), { force: true });
            }
          }
        }),
    };
  });
}
