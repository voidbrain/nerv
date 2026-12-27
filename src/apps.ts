import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { parseAgentFile, type AgentValue } from './apps-plist.ts';

/**
 * F-265-T03: the apps the owner registered, by docs/decisions/app-contract.md. This file reads an installed app, checks
 * it by the contract's safety rules, pins it, and keeps `apps.json` in NERV's home. It never starts anything.
 */
export const APPS_FILE = 'apps.json';
export const IDLE_MINUTES = 30;
/** A visible page reports its use once a minute: from three minutes on, one lost report ends nothing. */
export const isIdleTime = (minutes: unknown): boolean =>
  Number.isInteger(minutes) && Number(minutes) >= 3 && Number(minutes) <= 1440;

/** Where things are on this machine; tests give a scratch home. */
export interface AppsPlace {
  userHome: string;
  /** NERV's data home, where `apps.json` lives. */
  home: string;
  /** NERV's install folders. */
  installs: string[];
  uid: number;
  /** The folders launchd reads by itself. */
  launchdFolders: string[];
}
export function appsPlace(home: string): AppsPlace {
  const userHome = realpathSync(homedir());
  return {
    userHome,
    home,
    installs: [resolve(import.meta.dirname, '..'), join(userHome, '.nerv-app')],
    uid: process.getuid?.() ?? -1,
    launchdFolders: [join(userHome, 'Library/LaunchAgents'), '/Library/LaunchAgents', '/Library/LaunchDaemons'],
  };
}

export interface AppManifest {
  contract: 1;
  id: string;
  name: string;
  icon: string;
  what: { en: string; it: string };
  version: string;
  source: { checkout: string; commit: string };
  address: string;
  runs: 'on-demand' | 'always';
  data: 'own' | 'elsewhere';
  build?: string;
}
export interface MacApp {
  kind: 'mac';
  id: string;
  /** app.json as registered; its version and commit are those of that day. */
  app: AppManifest;
  /** The current version folder under `~/.<id>`: `app` or `versions/<commit>`. */
  current: string;
  previous?: string;
  fingerprint: string;
  /** The owner's own idle time; null: never. Absent: 30 minutes on demand, never when always on. */
  idleMinutes?: number | null;
}
export interface SiteApp {
  kind: 'site';
  id: string;
  name: string;
  address: string;
  /** The owner's own, given with the command; a card without them shows the name alone. */
  icon?: string;
  what?: { en: string; it: string };
}
export type AppEntry = MacApp | SiteApp;

const ID = /^[a-z][a-z0-9]{1,19}$/;
/** NERV's own names, programs whose folder is theirs, and ids whose variables (`NODE_…`) would steer the program. */
const RESERVED = new Set(
  'nerv coordinator agent ssh gnupg aws config cache claude codex docker npm git node dyld openssl ssl'.split(' '),
);
/** The contract's port table: one port per app; the others belong to NERV, development servers and FPVBuddy's tools. */
const APP_PORTS: Record<number, string> = {
  4310: 'clay',
  4330: 'hobo',
  4340: 'blueprints',
  4350: 'fpvbuddy',
  4360: 'bricks',
  4390: 'standin',
};
const TAKEN_PORTS = [4200, 4317, 4318, 4319, 4320, 8787];
const FOLDER = /^(?:app|versions\/[0-9a-f]{40})$/;
export const isVersionFolder = (name: unknown): name is string => typeof name === 'string' && FOLDER.test(name);
const AGENT_KEYS = new Set([
  'Label',
  'ProgramArguments',
  'WorkingDirectory',
  'EnvironmentVariables',
  'RunAtLoad',
  'KeepAlive',
  'StandardOutPath',
  'StandardErrorPath',
  'Umask',
  'ThrottleInterval',
  'ExitTimeOut',
  'ProcessType',
]);

/** Minutes without use before NERV stops it; null: never. */
export const idleMinutes = ({ app, idleMinutes: own }: MacApp): number | null =>
  own !== undefined ? own : app.runs === 'always' ? null : IDLE_MINUTES;
export const appLabel = (id: string) => `com.voidbrain.${id}`;
export const appBase = (place: AppsPlace, id: string) => join(place.userHome, `.${id}`);
export const appPort = (address: string) => Number(address.slice(address.lastIndexOf(':') + 1));
/** The launchd file: launchd reads the first folder at every login; it never reads the second by itself. */
export const agentPath = (place: AppsPlace, id: string, runs: AppManifest['runs']) =>
  runs === 'always'
    ? join(place.userHome, 'Library/LaunchAgents', `${appLabel(id)}.plist`)
    : join(appBase(place, id), 'agent.plist');

export function checkAppId(id: string | undefined): asserts id is string {
  if (!id || !ID.test(id))
    throw new Error('An app id has 2 to 20 small letters and digits, starts with a letter and has no dash.');
  if (RESERVED.has(id)) throw new Error(`The id ${id} is reserved: another program uses that name.`);
}

const isText = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.trim() !== '' && v.length <= max && !/[\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(v);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isPlainPath = (v: unknown): v is string => isText(v, 1000) && isAbsolute(v) && normalize(v) === v;
function onlyKeys(v: unknown, required: string[], optional: string[], where: string): Record<string, unknown> {
  if (!isRecord(v)) throw new Error(`${where} is not an object.`);
  for (const key of required) if (!(key in v)) throw new Error(`${where} has no ${key}.`);
  for (const key of Object.keys(v))
    if (!required.includes(key) && !optional.includes(key)) throw new Error(`${where} has an unknown field: ${key}.`);
  return v;
}

function checkManifest(value: unknown, id: string): AppManifest {
  const m = onlyKeys(
    value,
    ['contract', 'id', 'name', 'icon', 'what', 'version', 'source', 'address', 'runs', 'data'],
    ['build'],
    'app.json',
  );
  const bad = (field: string, rule: string) => new Error(`app.json: ${field} ${rule}.`);
  if (m.contract !== 1) throw bad('contract', 'must be 1');
  if (m.id !== id) throw bad('id', `must be ${id}`);
  if (!isText(m.name, 40)) throw bad('name', 'must be 1 to 40 characters');
  if (!isText(m.icon, 16)) throw bad('icon', 'must be one icon');
  const what = onlyKeys(m.what, ['en', 'it'], [], 'app.json: what');
  if (!isText(what.en, 120) || !isText(what.it, 120)) throw bad('what', 'must be 1 to 120 characters per language');
  if (!isText(m.version, 40)) throw bad('version', 'must be 1 to 40 characters');
  const source = onlyKeys(m.source, ['checkout', 'commit'], [], 'app.json: source');
  if (!isPlainPath(source.checkout)) throw bad('source.checkout', 'must be a full path');
  if (typeof source.commit !== 'string' || !/^[0-9a-f]{40}$/.test(source.commit))
    throw bad('source.commit', 'must be a full commit id');
  if (
    typeof m.address !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(m.address) ||
    appPort(m.address) < 1024 ||
    appPort(m.address) > 65535
  )
    throw bad('address', 'must be http://127.0.0.1:<port>, with a port from 1024 and nothing after it');
  if (m.runs !== 'on-demand' && m.runs !== 'always') throw bad('runs', 'must be on-demand or always');
  if (m.data !== 'own' && m.data !== 'elsewhere') throw bad('data', 'must be own or elsewhere');
  if (
    'build' in m &&
    (!isText(m.build, 200) || !/^[\w.-]+(?:\/[\w.-]+)*$/.test(m.build) || m.build.split('/').includes('..'))
  )
    throw bad('build', 'must be a file inside the version folder');
  return value as AppManifest;
}

/** The app cannot be registered or shown because a file of it is not there. */
export class NotInstalled extends Error {}

/** Every part from the owner's home to `path`: the owner's, not writable by others, no link. A missing part ends it. */
export function checkOwned(place: AppsPlace, path: string, mayMiss = false): void {
  if (path !== place.userHome && !path.startsWith(place.userHome + sep))
    throw new Error(`${path} is outside the owner's home folder.`);
  const parts = path.slice(place.userHome.length).split(sep).filter(Boolean);
  for (let i = 0; i <= parts.length; i++) {
    const part = join(place.userHome, ...parts.slice(0, i));
    const s = lstatSync(part, { throwIfNoEntry: false });
    if (!s) {
      if (mayMiss) return;
      throw new NotInstalled(`${part} is not there.`);
    }
    if (s.isSymbolicLink()) throw new Error(`${part} is a link.`);
    if (s.uid !== place.uid) throw new Error(`${part} belongs to another user.`);
    if (s.mode & 0o022) throw new Error(`${part}: others can write it.`);
    if (i < parts.length && !s.isDirectory()) throw new Error(`${part} is not a folder.`);
    if (i === parts.length && !s.isFile() && !s.isDirectory()) throw new Error(`${part} is not a plain file.`);
  }
}

/**
 * Node by absolute path. A package manager's link is followed: what it leads to must be called node too, so that a link
 * cannot stand for a shell, and must not be writable by others. A renamed program cannot be told from Node.
 */
function checkNode(place: AppsPlace, program: AgentValue | undefined): { node: string; leadsTo: string } {
  if (typeof program !== 'string' || !isPlainPath(program) || basename(program) !== 'node')
    throw new Error('The launchd file must run Node by its full path.');
  const s = statSync(program, { throwIfNoEntry: false });
  if (!s?.isFile()) throw new Error(`Node is not at ${program}.`);
  const leadsTo = realpathSync(program);
  if (basename(leadsTo) !== 'node') throw new Error(`${program} leads to ${leadsTo}, which is not Node.`);
  if ((s.uid !== 0 && s.uid !== place.uid) || s.mode & 0o022)
    throw new Error(`Node at ${program} can be changed by others.`);
  return { node: program, leadsTo };
}

export interface InstalledApp {
  agent: string;
  app: AppManifest;
  current: string;
  args: string[];
  /** The program behind the Node path, when that is a link. */
  leadsTo: string;
  /** Where launchd puts what the app prints as an error. */
  log: string;
  /** Names of the launchd file's variables, never their values. */
  variables: string[];
  fingerprint: string;
}

/**
 * The app as it is on the disk now, checked by every rule that needs only its own files. `runs` says which launchd file
 * to read; without it (registration) exactly one of the two may exist. `next` (an update) is the launchd text that is
 * not in place yet, and the folder it names, which may still be called `versions/<commit>.new`.
 */
export function inspectApp(
  place: AppsPlace,
  id: string,
  runs?: AppManifest['runs'],
  next?: { text: string; folder: string },
): InstalledApp {
  const base = appBase(place, id);
  const found = (runs ? [runs] : (['on-demand', 'always'] as const)).filter((r) => existsSync(agentPath(place, id, r)));
  if (!found.length) throw new NotInstalled(`${id} is not installed: it has no launchd file.`);
  if (found.length > 1) throw new Error(`${id} has two launchd files: keep one.`);
  const agent = agentPath(place, id, found[0]!);
  checkOwned(place, agent);
  const file = parseAgentFile(next?.text ?? readFileSync(agent, 'utf8'));
  const bad = (key: string, rule: string) => new Error(`The launchd file: ${key} ${rule}.`);
  for (const key of Object.keys(file)) if (!AGENT_KEYS.has(key)) throw bad(key, 'is not allowed');
  if (file.Label !== appLabel(id)) throw bad('Label', `must be ${appLabel(id)}`);

  const args = file.ProgramArguments;
  if (!Array.isArray(args) || args.length !== 2)
    throw bad('ProgramArguments', 'must be Node and one file, nothing else');
  const { node, leadsTo } = checkNode(place, args[0]);
  const program = args[1];
  const inside = typeof program === 'string' && program.startsWith(base + sep) ? program.slice(base.length + 1) : '';
  const current = /^(app|versions\/[^/]+)\/./.exec(inside)?.[1] ?? '';
  if (!isPlainPath(program) || (next ? current !== next.folder : !FOLDER.test(current)))
    throw bad('ProgramArguments', `must run a file in a version folder of ${base}`);
  const folder = join(base, current);

  const work = file.WorkingDirectory;
  if (!isPlainPath(work) || (work !== base && !work.startsWith(base + sep)))
    throw bad('WorkingDirectory', `must be ${base} or inside it`);
  for (const key of ['StandardOutPath', 'StandardErrorPath']) {
    const log = file[key];
    if (!isPlainPath(log) || dirname(log) !== join(base, 'logs')) throw bad(key, `must be a file in ${base}/logs`);
    checkOwned(place, log, true);
  }
  const variables = file.EnvironmentVariables ?? {};
  if (!isRecord(variables)) throw bad('EnvironmentVariables', 'must be a list of names and values');
  const own = `${id.toUpperCase()}_`;
  for (const [name, v] of Object.entries(variables))
    if (
      typeof v !== 'string' ||
      (!['PATH', 'LANG', 'TZ'].includes(name) && !(name.startsWith(own) && /^[A-Z0-9_]+$/.test(name.slice(own.length))))
    )
      throw bad(`the variable ${name}`, 'is not allowed');
  if (file.RunAtLoad !== true) throw bad('RunAtLoad', 'must be true');
  if (found[0] === 'always' ? file.KeepAlive !== true : (file.KeepAlive ?? false) !== false)
    throw bad('KeepAlive', found[0] === 'always' ? 'must be true for an always-on app' : 'must be absent on demand');
  const umask = file.Umask;
  if (umask !== undefined && (typeof umask !== 'number' || umask > 0o777 || (umask & 0o022) !== 0o022))
    throw bad('Umask', 'must be a number that lets only the owner write (18 is 022)');
  const kind = file.ProcessType;
  if (kind !== undefined && !['Background', 'Standard', 'Adaptive', 'Interactive'].includes(kind as string))
    throw bad('ProcessType', 'must be Background, Standard, Adaptive or Interactive');
  if (file.ThrottleInterval !== undefined && typeof file.ThrottleInterval !== 'number')
    throw bad('ThrottleInterval', 'must be a number');
  const exit = file.ExitTimeOut;
  if (exit !== undefined && (typeof exit !== 'number' || exit < 1 || exit > 20))
    throw bad('ExitTimeOut', 'must be 1 to 20');

  checkOwned(place, work);
  checkOwned(place, program);
  checkOwned(place, join(folder, 'app.json'));
  let read: unknown;
  try {
    read = JSON.parse(readFileSync(join(folder, 'app.json'), 'utf8'));
  } catch {
    throw new Error('app.json is not JSON.');
  }
  const app = checkManifest(read, id);
  if (app.runs !== found[0])
    throw new Error(`app.json says ${app.runs}, and its launchd file is the one of an app that is ${found[0]}.`);
  if (current !== 'app' && current.replace(/\.new$/, '') !== `versions/${app.source.commit}`)
    throw new Error('app.json: source.commit is not the commit its version folder is named after.');
  if (app.build) checkOwned(place, join(folder, app.build));

  // What is pinned: everything except the version folder's own path, `version` and `source.commit`.
  const mark = (v: AgentValue): AgentValue => {
    if (typeof v === 'string')
      return v === folder || v.startsWith(folder + sep) ? '<version folder>' + v.slice(folder.length) : v;
    if (Array.isArray(v)) return v.map(mark);
    return typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mark(x)])) : v;
  };
  const pinned = {
    file: mark(file),
    app: [
      app.contract,
      app.id,
      app.name,
      app.icon,
      app.what.en,
      app.what.it,
      app.source.checkout,
      app.address,
      app.runs,
      app.data,
      app.build ?? null,
    ],
  };
  return {
    agent,
    app,
    current,
    args: [node, program],
    leadsTo,
    log: file.StandardErrorPath as string,
    variables: Object.keys(variables),
    fingerprint: createHash('sha256').update(JSON.stringify(pinned)).digest('hex'),
  };
}

const real = (path: string) => (existsSync(path) ? realpathSync(path) : resolve(path));
const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(outer + sep);

/** The marks an ordinary launchd file has besides comments and CDATA; none holds a < or > of its own. */
const TAG = /<\/?[a-z]+(?:\s+[a-z]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'|[\w.]+))*\s*\/?>/iy;
const DOCTYPE = /<!DOCTYPE\s+plist(?:\s+(?:"[^"<>]*"|'[^'<>]*'|[\w.:/-]+))*\s*>/iy;
const DECLARATION =
  /<\?xml(?:\s+(?:version|standalone)\s*=\s*(?:"[\w.]*"|'[\w.]*'|[\w.]+)|\s+encoding\s*=\s*(?:"utf-8"|'utf-8'|utf-8))*\s*\?>/iy;

/**
 * Another program's launchd file as plain words, read once from start to end: comments left out, CDATA and
 * character codes as the text they stand for. `sure` is false when it has any other mark than those above, such as an
 * open comment, words of its own, a processing instruction or an encoding that is not UTF-8: macOS may then read it
 * differently, and the owner is told.
 */
function plainWords(file: string): { words: string; sure: boolean } {
  const text = file.replaceAll('\0', '');
  if (file.startsWith('bplist')) return { words: text, sure: true };
  const first = text.indexOf('<');
  let words = '';
  // The older form of a plist, { Label = "…"; }, has codes of its own.
  let sure = !file.includes('\0') && /^(?:\xef\xbb\xbf)?\s*</.test(file);
  let at = 0;
  const unclosed = new Set<string>(); // a close not found once is not further on either
  /** Where the mark that starts at `mark` ends, when it is one of `form`. */
  const endOf = (form: RegExp, mark: number) => {
    form.lastIndex = mark;
    return form.test(text) ? form.lastIndex : 0;
  };
  for (;;) {
    const mark = text.indexOf('<', at);
    words += text.slice(at, mark < 0 ? text.length : mark);
    if (mark < 0) break;
    const [open, close] = text.startsWith('<!--', mark) ? ['<!--', '-->'] : ['<![CDATA[', ']]>'];
    // To macOS <!--> is a whole comment, so its close may share the two dashes.
    const from = mark + (open === '<!--' ? 2 : open.length);
    const end = text.startsWith(open, mark) && !unclosed.has(close) ? text.indexOf(close, from) : -1;
    if (end < 0 && text.startsWith(open, mark)) unclosed.add(close);
    if (end >= 0) {
      if (open !== '<!--') words += text.slice(from, end);
      at = end + close.length;
      continue;
    }
    const known = endOf(TAG, mark) || endOf(DOCTYPE, mark) || (mark === first && endOf(DECLARATION, mark));
    sure &&= Boolean(known);
    at = known || mark + 1;
    words += text.slice(mark, at);
  }
  words = words.replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hex: string | undefined, dec: string | undefined) =>
    String.fromCharCode(hex ? parseInt(hex, 16) : Number(dec)),
  );
  return { words, sure };
}

/** Whether the words name the label or the folder of `id`, and not a longer name. A Mac's disk ignores case. */
function namesApp(words: string, id: string): boolean {
  const text = words.toLowerCase();
  const name = `.${id}`;
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (text.startsWith('bplist')) return true; // a binary file has no clear edge of a word
    const before = text.slice(0, at);
    const starts = before.endsWith('com.voidbrain') || !/[a-z0-9_-]$/.test(before.slice(-1));
    if (starts && !/^[a-z0-9._-]/.test(text.slice(at + name.length, at + name.length + 1))) return true;
  }
  return false;
}

/**
 * The rules of a registration that look beyond the app's own files: folder, port and other launchd files. Returns the
 * launchd files that could not be read or understood, for the owner to know.
 */
export function checkRoom(
  place: AppsPlace,
  installed: InstalledApp,
  apps: Map<string, AppEntry>,
  nervPorts: number[],
): string[] {
  const { id, address } = installed.app;
  const base = real(appBase(place, id));
  for (const own of [place.home, ...place.installs].map(real))
    if (holds(base, own) || holds(own, base)) throw new Error(`${base} and NERV's own folder ${own} overlap.`);

  const port = appPort(address);
  const holder = APP_PORTS[port];
  if ((holder && holder !== id) || TAKEN_PORTS.includes(port) || nervPorts.includes(port))
    throw new Error(`Port ${port} belongs to ${holder ?? 'NERV or a development server'}.`);
  for (const other of apps.values())
    if (other.kind === 'mac' && other.id !== id && appPort(other.app.address) === port)
      throw new Error(`Port ${port} is the one of ${other.id}.`);

  const unread: string[] = [];
  for (const folder of place.launchdFolders) {
    if (!existsSync(folder)) continue;
    for (const name of readdirSync(folder)) {
      const path = join(folder, name);
      if (!name.endsWith('.plist') || path === installed.agent) continue;
      let text: ReturnType<typeof plainWords>;
      try {
        text = plainWords(readFileSync(path, 'latin1'));
      } catch {
        unread.push(path);
        continue;
      }
      if (!text.sure) unread.push(path);
      if (namesApp(text.words, id)) throw new Error(`${path} uses the label or the folder of ${id}.`);
    }
  }
  return unread;
}

export function checkSite(
  id: string,
  name: string,
  url: string,
  more: { icon?: unknown; what?: unknown } = {},
): SiteApp {
  checkAppId(id);
  if (!isText(name, 40)) throw new Error('A website needs a name of 1 to 40 characters.');
  const { icon } = more;
  if (icon !== undefined && !isText(icon, 16)) throw new Error('The icon must be one emoji.');
  const what = more.what === undefined ? undefined : onlyKeys(more.what, ['en', 'it'], [], 'what');
  if (what && !(isText(what.en, 120) && isText(what.it, 120)))
    throw new Error('What it is needs 1 to 120 characters in English and in Italian.');
  const u = URL.canParse(url) ? new URL(url) : undefined;
  if (!u || u.protocol !== 'https:' || u.username || u.password || u.href.length > 500)
    throw new Error('A website needs an https address without a sign-in in it.');
  return {
    kind: 'site',
    id,
    name,
    address: u.href,
    ...(icon ? { icon } : {}),
    ...(what ? { what: { en: what.en as string, it: what.it as string } } : {}),
  };
}

function checkEntry(value: unknown): AppEntry {
  if (!isRecord(value)) throw new Error('an entry is not an object.');
  if (value.kind === 'site') {
    const s = onlyKeys(value, ['kind', 'id', 'name', 'address'], ['icon', 'what'], 'a website');
    return checkSite(String(s.id), String(s.name), String(s.address), s);
  }
  const e = onlyKeys(value, ['kind', 'id', 'app', 'current', 'fingerprint'], ['previous', 'idleMinutes'], 'an app');
  const id = String(e.id);
  checkAppId(id);
  checkManifest(e.app, id);
  const idle = e.idleMinutes;
  if (
    e.kind !== 'mac' ||
    ![e.current, e.previous ?? 'app'].every((f) => typeof f === 'string' && FOLDER.test(f)) ||
    typeof e.fingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(e.fingerprint) ||
    !(idle === undefined || idle === null || isIdleTime(idle))
  )
    throw new Error(`${id} has a wrong value.`);
  return value as unknown as MacApp;
}

/** The registered apps by id. A file that cannot be read is an error, never an empty list. */
export function readApps(home: string): Map<string, AppEntry> {
  const path = join(home, APPS_FILE);
  if (!existsSync(path)) return new Map();
  try {
    const v = onlyKeys(JSON.parse(readFileSync(path, 'utf8')), ['version', 'apps'], [], 'the file');
    if (v.version !== 1 || !Array.isArray(v.apps)) throw new Error('it is of another version.');
    const apps = new Map(v.apps.map(checkEntry).map((e) => [e.id, e]));
    if (apps.size !== v.apps.length) throw new Error('an app is in it twice.');
    return apps;
  } catch (e) {
    throw new Error(`NERV cannot read ${APPS_FILE}, so it starts no app: ${e instanceof Error ? e.message : ''}`);
  }
}

/**
 * F-265-T10: the ports on this machine that a job with a network never reaches, besides NERV's own: whoever reaches an
 * app's port can read and change its data. The contract's fixed ports count too: an app that was removed, or never
 * registered, can still run. FPVBuddy's tools service is no app, so its port is named here.
 */
export function jobDeniedPorts(home: string): number[] {
  const registered = [...readApps(home).values()].flatMap((e) => (e.kind === 'mac' ? [appPort(e.app.address)] : []));
  return [...new Set([8787, ...Object.keys(APP_PORTS).map(Number), ...registered])];
}

/**
 * One line in the service's own log (docs/decisions/app-contract.md, "What is written down"). False when it cannot be
 * written: that never undoes what was done.
 */
export function logApp(home: string, id: string, what: string, now: number): boolean {
  try {
    appendFileSync(join(home, 'service.log'), `apps: ${id} ${what}, ${new Date(now).toISOString()}\n`, { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** Replaced whole and flushed, the folder too, so a reader or a power cut never meets half a file. */
export function writeWhole(path: string, text: string, mode = 0o600): void {
  const temporary = `${path}.${process.pid}.tmp`;
  const file = openSync(temporary, 'w', mode);
  try {
    writeFileSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
  // Windows cannot flush a folder (EPERM).
  if (process.platform === 'win32') return;
  const folder = openSync(dirname(path), 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}
/**
 * F-265-T07: reads, changes and writes apps.json with no other process of NERV between: two updates can end at once.
 * SQLite's lock on an empty file is the system's own, so a process that dies leaves none behind.
 */
export function changeApps(home: string, change: (apps: Map<string, AppEntry>) => void): void {
  const lock = new DatabaseSync(join(home, 'apps-json.lock'), { timeout: 5000 });
  try {
    lock.exec('BEGIN EXCLUSIVE');
    const apps = readApps(home);
    change(apps);
    writeApps(home, apps);
  } finally {
    lock.close();
  }
}
export const writeApps = (home: string, apps: Map<string, AppEntry>): void =>
  writeWhole(join(home, APPS_FILE), JSON.stringify({ version: 1, apps: [...apps.values()] }, null, 2) + '\n');
