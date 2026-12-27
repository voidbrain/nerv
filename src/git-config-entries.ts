/**
 * F-239-T02: what git reads in a config file, which of it counts as a change of the shared config, and what of a change
 * the owner may see (src/shared-git-config.ts). Plain TypeScript.
 */
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { redactOutput } from './coding-job-output.ts';
import type { GitSettingsKey } from './git-settings-text.ts';

const run = promisify(execFile);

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
export const entriesOf = (list: string): ConfigEntry[] =>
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
export function isBranchKey(e: ConfigEntry, running: readonly string[]): boolean {
  if (!e.key.toLowerCase().startsWith('branch.')) return false;
  const rest = e.key.slice('branch.'.length);
  const dot = rest.lastIndexOf('.');
  if (dot < 0) return true;
  const variable = rest.slice(dot + 1).toLowerCase();
  if (variable === 'pushremote') return false;
  return !((variable === 'remote' || variable === 'merge') && running.includes(rest.slice(0, dot)));
}

/**
 * Keys that run nothing and lead nowhere else, which gh, git-lfs and git write on their own: `gh`'s mark on the remote it
 * goes by (not one that names another repository), the format of the large files, git's own upkeep.
 */
const harmless = ({ key, value }: ConfigEntry): boolean =>
  (/^remote\..*\.gh-resolved$/s.test(key) && value === 'base') ||
  key === 'lfs.repositoryformatversion' ||
  key === 'maintenance.auto';

/** The entries that count, sorted by key where git gives the order of different keys no meaning. */
export function counted(list: ConfigEntry[], running: readonly string[]): ConfigEntry[] {
  const rest = list.filter((e) => !isBranchKey(e, running) && !harmless(e));
  // A file taken in overrides what stands before it; the sign-in helpers of all addresses are one list.
  if (rest.some((e) => /^include(?:if)?\./i.test(e.key))) return rest;
  const by = ({ key }: ConfigEntry) => (key.startsWith('credential.') ? 'credential' : key);
  return rest.sort((a, b) => (by(a) < by(b) ? -1 : by(a) > by(b) ? 1 : 0));
}

export const readEntries = (config: Buffer): ConfigEntry[] | undefined => {
  try {
    const list = ['config', '--file', '-', '--no-includes', '--list', '--null'];
    return entriesOf(
      execFileSync('git', list, { input: config, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, stdio: 'pipe' }),
    );
  } catch {
    return undefined; // a config git cannot read
  }
};

/** A key without what may hold a secret or fill the screen: an address between its two names is left out. */
function shownKey(key: string): string {
  const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
  const name = (text: string) => (/^[a-z0-9-]{1,40}$/i.test(text) ? text : '…');
  const between = key.slice(first + 1, last);
  const shown = [
    name(key.slice(0, first)),
    ...(last > first ? [/^[\w./-]{1,40}$/.test(between) ? between : '…'] : []),
    name(key.slice(last + 1)),
  ].join('.');
  return redactOutput(shown) === shown ? shown : '…';
}
/** On or off, `null` for a key that is not there; undefined for any other value, which could hold a secret. */
function shownValue(values: (string | undefined)[] | undefined): string | null | undefined {
  if (!values) return null;
  const all = values.map((value) => value ?? 'true');
  return all.every((value) => /^(?:true|false|yes|no|on|off)$/i.test(value)) ? all.join(', ') : undefined;
}
export function differing(was: ConfigEntry[], is: ConfigEntry[]): GitSettingsKey[] {
  const values = (list: ConfigEntry[]) => {
    const of = new Map<string, (string | undefined)[]>();
    for (const e of list) of.set(e.key, [...(of.get(e.key) ?? []), e.value]);
    return of;
  };
  const [a, b] = [values(was), values(is)];
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((key) => JSON.stringify(a.get(key)) !== JSON.stringify(b.get(key)))
    .map((key) => {
      const [before, now] = [shownValue(a.get(key)), shownValue(b.get(key))];
      return { key: shownKey(key), ...(before === undefined || now === undefined ? {} : { before, now }) };
    });
}
