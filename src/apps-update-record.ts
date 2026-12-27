import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  type Stats,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { AppRow, UpdateFailure } from './app-row.ts';
import { lockHolder } from './apps-lock.ts';
import type { AppWork, Probes } from './apps-state.ts';
import { appBase, checkAppId, checkOwned, isVersionFolder, writeWhole, type AppsPlace, type MacApp } from './apps.ts';
import { NODE_FLAGS } from './process-client.ts';

/**
 * F-265-T07: what NERV keeps on the disk about an app's update (docs/decisions/app-contract.md, "Update"): the record
 * of the last one, which holds everything the way back needs, and the list of what NERV made and so may delete.
 */
export type UpdatePhase = 'ask' | 'build' | 'stop' | 'copy' | 'switch' | 'try' | 'back' | 'done';
export interface UpdateRecord {
  version: 1;
  id: string;
  phase: UpdatePhase;
  startedAt: string;
  /** When the launchd file was about to change: what was saved later is the new version's. */
  switchedAt?: string;
  /** The version folder before and after. */
  from: string;
  to: string;
  fromVersion: string;
  /** `previous` of apps.json before the update. */
  previous?: string;
  /** The whole launchd file of before. */
  agent: string;
  /** The app ran when the update stopped it. */
  ran: boolean;
  /** Its data is in `~/.<id>/data`, and that folder was there. */
  ownData: boolean;
  hadData: boolean;
  snapshot: string;
  /** Where a way back puts what the new version saved. */
  aside: string;
  /** The way back has done that, or found nothing to put aside. */
  setAside?: true;
  /** The running build's process group, cleared when it ends: a killed job leaves it for the next update to end. */
  build?: { pid: number; started: string };
  failed?: { why: UpdateFailure; detail?: string };
}
const PHASES: UpdatePhase[] = ['ask', 'build', 'stop', 'copy', 'switch', 'try', 'back', 'done'];
const TIME = String.raw`\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ`;
const SNAPSHOT = new RegExp(`^snapshots/${TIME}$`);
const ASIDE = new RegExp(`^data-set-aside-${TIME}$`);
const MADE = new RegExp(`^(?:versions/[0-9a-f]{40}(?:\\.new)?|snapshots/${TIME}(?:\\.new)?|data\\.new)$`);
/** A time as a folder's name. */
export const timeName = (ms: number): string => new Date(ms).toISOString().slice(0, 19).replaceAll(':', '-') + 'Z';
/** From `switch` on, and until `done`, the installed app may be changed. */
export const isOpen = (phase: UpdatePhase): phase is 'switch' | 'try' | 'back' =>
  phase === 'switch' || phase === 'try' || phase === 'back';

const folder = (home: string) => join(home, 'app-updates');
export const updateFile = (home: string, id: string, kind: 'json' | 'made.json' | 'plist' | 'log') =>
  join(folder(home), `${id}.${kind}`);

/** The last update's record; undefined: there was none. One that cannot be read is an error, never "none". */
export function readRecord(home: string, id: string): UpdateRecord | undefined {
  const path = updateFile(home, id, 'json');
  if (!existsSync(path)) return undefined;
  try {
    const r = JSON.parse(readFileSync(path, 'utf8')) as UpdateRecord;
    const texts = [r.startedAt, r.from, r.to, r.fromVersion, r.agent, r.snapshot, r.aside, r.switchedAt ?? ''];
    const build =
      r.build === undefined ||
      (typeof r.build === 'object' &&
        r.build !== null &&
        !Array.isArray(r.build) &&
        Number.isInteger(r.build.pid) &&
        r.build.pid > 1 &&
        typeof r.build.started === 'string' &&
        r.build.started.trim() !== '');
    const sound =
      r.version === 1 &&
      r.id === id &&
      PHASES.includes(r.phase) &&
      texts.every((v) => typeof v === 'string') &&
      [r.from, r.to, r.previous ?? 'app'].every(isVersionFolder) &&
      [r.ran, r.ownData, r.hadData].every((v) => typeof v === 'boolean') &&
      SNAPSHOT.test(r.snapshot) &&
      ASIDE.test(r.aside) &&
      build;
    if (sound) return r;
  } catch {
    // said below
  }
  throw new Error(`NERV cannot read the record of its last update, ${path}, so it changes nothing.`);
}
export function writeRecord(home: string, r: UpdateRecord): void {
  mkdirSync(folder(home), { recursive: true, mode: 0o700 });
  writeWhole(updateFile(home, r.id, 'json'), JSON.stringify(r, null, 2) + '\n');
}

/** What the row must know of an update: it runs, it stopped halfway, or why the last one changed nothing. */
export async function updateWork(place: AppsPlace, probes: Probes, id: string): Promise<AppWork> {
  // A lock that cannot be read refuses every operation; the row still says how the app is.
  if ((await lockHolder(place.home, id, probes).catch(() => null)) === 'update') return { updating: true };
  let r: UpdateRecord | undefined;
  try {
    r = readRecord(place.home, id);
  } catch (e) {
    return { unsure: (e as Error).message };
  }
  if (!r) return {};
  const failed = r.failed ?? (r.phase === 'done' ? undefined : { why: 'interrupted' as const });
  if (!isOpen(r.phase)) return failed ? { failed: { ...failed, from: r.from } } : {};
  const back: NonNullable<AppRow['back']> = {
    version: r.fromVersion,
    since: r.switchedAt ?? r.startedAt,
    ...(r.ownData ? { folder: join(appBase(place, id), r.aside) } : {}),
  };
  return {
    unfinished: { phase: r.phase, folder: r.to, back },
    ...(r.failed ? { failed: { ...r.failed, from: r.from } } : {}),
  };
}

/** Why an update ended; the page has the sentence for each `why`. */
export class UpdateFailed extends Error {
  readonly why: UpdateFailure;
  readonly detail?: string;
  constructor(why: UpdateFailure, detail?: string) {
    super(detail ? `${why}: ${detail}` : why);
    this.why = why;
    this.detail = detail;
  }
}

export const look = (path: string): Stats | undefined => lstatSync(path, { throwIfNoEntry: false });
export function flushFolder(path: string): void {
  const f = openSync(path, 'r');
  try {
    fsyncSync(f);
  } finally {
    closeSync(f);
  }
}

/**
 * The folders NERV made for one app, by their names under `~/.<id>`: written down before each is made, struck off after
 * it is deleted. NERV deletes nothing else, except the first install once no version needs it.
 */
export class MadeFolders {
  readonly #place: AppsPlace;
  readonly #id: string;
  readonly #base: string;
  #names: string[];

  constructor(place: AppsPlace, id: string) {
    this.#place = place;
    this.#id = id;
    this.#base = appBase(place, id);
    const path = updateFile(place.home, id, 'made.json');
    if (existsSync(path)) {
      let names: unknown;
      try {
        names = (JSON.parse(readFileSync(path, 'utf8')) as { made?: unknown } | null)?.made;
      } catch {
        // said below
      }
      if (!Array.isArray(names) || !names.every((n) => typeof n === 'string' && MADE.test(n)))
        throw new UpdateFailed('list', path);
      this.#names = names as string[];
    } else {
      const filled = (name: string) => existsSync(join(this.#base, name)) && readdirSync(join(this.#base, name)).length;
      if (filled('versions') || filled('snapshots') || existsSync(join(this.#base, 'data.new')))
        throw new UpdateFailed('list', path);
      this.#names = [];
      this.#write();
    }
  }
  #write(): void {
    mkdirSync(folder(this.#place.home), { recursive: true, mode: 0o700 });
    writeWhole(
      updateFile(this.#place.home, this.#id, 'made.json'),
      JSON.stringify({ version: 1, made: this.#names }, null, 2) + '\n',
    );
  }
  #strike(...names: string[]): void {
    this.#names = this.#names.filter((n) => !names.includes(n));
    this.#write();
  }

  /** The finished folder gets its lasting name; the one it had while it was made is no longer NERV's. */
  finish(name: string, later: string): void {
    renameSync(join(this.#base, name), join(this.#base, later));
    flushFolder(resolve(this.#base, later, '..'));
    this.#strike(name);
  }

  /** Makes `name` as an empty folder, with the name it gets later on the list too. What exists is never taken over. */
  make(name: string, later: string): string {
    const path = join(this.#base, name);
    for (const each of [name, later]) {
      if (this.#names.includes(each)) this.remove(each);
      if (look(join(this.#base, each))) throw new UpdateFailed('exists', join(this.#base, each));
    }
    const parent = resolve(path, '..');
    if (!look(parent)) mkdirSync(parent, { mode: 0o700 });
    checkOwned(this.#place, parent);
    this.#names.push(name, ...(MADE.test(later) ? [later] : []));
    this.#write();
    try {
      mkdirSync(path, { mode: 0o700 });
    } catch (e) {
      this.#strike(name, later); // somebody else made it a moment ago
      throw (e as NodeJS.ErrnoException).code === 'EEXIST' ? new UpdateFailed('exists', path) : e;
    }
    return path;
  }

  /** Deletes one listed folder: its exact place, no link on the way, and for a finished version its own app.json. */
  remove(name: string): void {
    if (!this.#names.includes(name)) throw new UpdateFailed('list', join(this.#base, name));
    if (this.#delete(name)) this.#strike(name);
  }
  /** False when it stays, because it is not what its name says. */
  #delete(name: string): boolean {
    const path = join(this.#base, name);
    if (!look(path)) return true;
    checkOwned(this.#place, path);
    if (isVersionFolder(name) && !this.#isOurs(name)) return false;
    rmSync(path, { recursive: true, force: true });
    flushFolder(resolve(path, '..'));
    return true;
  }
  #isOurs(name: string): boolean {
    try {
      const path = join(this.#base, name, 'app.json');
      checkOwned(this.#place, path);
      const m = JSON.parse(readFileSync(path, 'utf8')) as { id?: unknown; source?: { commit?: unknown } };
      return m.id === this.#id && (name === 'app' || name === `versions/${String(m.source?.commit)}`);
    } catch {
      return false;
    }
  }

  /** Before an update: every version but the current and the previous one, what is half made, all but three snapshots. */
  clean({ current, previous }: MacApp): void {
    const kept = this.#names
      .filter((n) => SNAPSHOT.test(n))
      .sort()
      .slice(-3);
    for (const name of [...this.#names])
      if (name !== current && name !== previous && !kept.includes(name)) this.remove(name);
    if (current !== 'app' && previous !== 'app') this.#delete('app');
  }
}

export const jobLabel = (id: string) => `io.nerv.app-update.${id}`;
const xml = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The update's own launchd job: NERV's Node, NERV's command and the app's id. A NERV restart does not end it. */
export function jobPlist(home: string, id: string, what: 'update' | 'back'): string {
  checkAppId(id);
  const source = resolve(import.meta.dirname, '..');
  const args = [process.execPath, ...NODE_FLAGS, join(source, 'src/cli.ts'), 'apps', 'update-job', id, what];
  const log = xml(updateFile(home, id, 'log'));
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${jobLabel(id)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key><string>${xml(source)}</string>
  <key>EnvironmentVariables</key>
  <dict><key>NERV_HOME</key><string>${xml(home)}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>Umask</key><integer>18</integer>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}
export function writeJob(home: string, id: string, what: 'update' | 'back'): string {
  mkdirSync(folder(home), { recursive: true, mode: 0o700 });
  const path = updateFile(home, id, 'plist');
  writeWhole(path, jobPlist(home, id, what));
  return path;
}
