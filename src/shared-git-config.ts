/**
 * B-389, F-239-T02: the config in a repository's shared Git folder while coding jobs run there. An agent that is not
 * sandboxed could write a program into it that NERV's git then runs, so it is compared with what it was before the first
 * of the jobs that run, put back when one changed it, and NERV's git for a job reads that copy (`goodSharedConfig`), never
 * the file as it stands. The copy is also kept in NERV's data until the last job ends, for a restart. Plain TypeScript.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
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
  jobs: Set<{ branch: string; changed: boolean }>;
}
/** By the repository's Git folder. */
const watches = new Map<string, Watch>();

/** Where the copy is kept; `dataDir` is NERV's data folder, outside every job's reach. */
function keptFiles(common: string, dataDir: string | undefined) {
  const dir = join(dataDir ?? join(common, 'nerv-runs'), 'shared-git-config');
  const id = createHash('sha256').update(common).digest('hex').slice(0, 16);
  return { dir, saved: `${id}.json`, replaced: `${id}.replaced` };
}

function readKept(common: string, dataDir: string | undefined): { saved: Buffer; branches: string[] } | undefined {
  const { dir, saved } = keptFiles(common, dataDir);
  if (!existsSync(join(dir, saved))) return undefined;
  const kept = JSON.parse(readFileSync(join(dir, saved), 'utf8')) as { config: string; branches: string[] };
  return { saved: Buffer.from(kept.config, 'base64'), branches: kept.branches };
}

function keep(common: string, dataDir: string | undefined, watch: Watch): void {
  const { dir, saved } = keptFiles(common, dataDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const branches = [...watch.jobs].map((j) => j.branch);
  replaceAdminFile(dir, saved, JSON.stringify({ config: watch.saved.toString('base64'), branches }), 0o600);
}

/** The shared config that NERV's git for a job goes by: as it was before the jobs that run, or that a stop interrupted. */
export function goodSharedConfig(common: string, dataDir?: string): Buffer {
  return watches.get(common)?.saved ?? readKept(common, dataDir)?.saved ?? readFileSync(join(common, 'config'));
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
  return stdout
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const at = entry.indexOf('\n');
      return at < 0 ? { key: entry, value: undefined } : { key: entry.slice(0, at), value: entry.slice(at + 1) };
    });
}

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
  mkdirSync(join(common, 'nerv-runs'), { recursive: true });
  const scratch = mkdtempSync(join(common, 'nerv-runs', 'config-'));
  const own = join(scratch, 'config');
  try {
    const entries = async (config: Buffer) => {
      writeFileSync(own, config);
      return configEntries(own).catch(() => undefined); // a config git cannot read is a change
    };
    const savedEntries = await entries(saved);
    const current = now && (await entries(now));
    const others = (list: ConfigEntry[]) => JSON.stringify(list.filter((e) => !isBranchKey(e, running)));
    if (current && savedEntries && others(current) === others(savedEntries)) return { config: now };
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
  /** What a run that a stop interrupted had changed, put back when this job joined: the words for the owner. */
  putBack?: string;
  /** Runs `fn` right after the config is put back, while no other job of NERV's touches it. */
  inTurn<T>(fn: () => Promise<T>): Promise<T>;
  /** The agent starts now: what changed before is not this job's. */
  began(): Promise<void>;
  /** Puts the config back; why the job fails when it was changed since the agent started, or null. */
  changed(): Promise<string | null>;
  /** The job is over; with the last one the copy goes. */
  leave(): Promise<void>;
}

/** A job of `branch` joins those that run in the repository; it has the config put back first, so it saves no change. */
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
    let watch = watches.get(common);
    let words: string | undefined;
    if (watch) watch.saved = await settle(watch);
    else {
      const kept = readKept(common, dataDir);
      const { config, replaced } = kept
        ? await putBack(common, kept.saved, kept.branches)
        : { config: readFileSync(join(common, 'config')) };
      if (replaced !== undefined) {
        words = `The shared Git config of ${dirname(common)} was changed since a job there was interrupted; NERV put back the one of before that job.`;
        if (replaced) {
          const files = keptFiles(common, dataDir);
          replaceAdminFile(files.dir, files.replaced, replaced, 0o600);
          words += ` The one it replaced is kept in ${join(files.dir, files.replaced)}.`;
        }
      }
      watch = { saved: config, jobs: new Set() };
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
      ...(words ? { putBack: words } : {}),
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
              const { dir, saved } = keptFiles(common, dataDir);
              rmSync(join(dir, saved), { force: true });
            }
          }
        }),
    };
  });
}
