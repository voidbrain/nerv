/**
 * F-174-T24 (docs/decisions/coding-remote-hosts.md, section 2): the hosts of the owner's `~/.ssh/config`, read to be
 * offered in Settings. It only reads text: nothing is run (`Match exec`, `ProxyCommand` and the like are never kept), no
 * key file is opened, and every name and address is checked before it leaves. `ssh` itself stays the one that decides
 * how to connect. The caller gives the path, so a test never reads the owner's folder. Plain TypeScript, no framework.
 */
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

export interface SshCandidate {
  /** The `Host` name: what NERV saves, and what `ssh` is given later. */
  alias: string;
  /** user@host:port as the config gives it, for the owner's page only: never saved or logged. */
  address: string;
  /** The `ProxyJump` value. */
  via?: string;
}

/**
 * What was left out: `broken` lines, a `name` that is not a plain host name, an `include` not followed (outside the
 * folder, not named as a config file, or maybe a key), a `match` rule not read, a `limit` reached.
 */
export type SshConfigNote = 'broken' | 'include' | 'limit' | 'match' | 'name';

export interface SshConfigRead {
  state: 'ok' | 'missing' | 'unreadable';
  hosts: SshCandidate[];
  notes: SshConfigNote[];
}

/** `depth` is ssh's own limit for Include; `bytes` is for the config and its included files together. */
export const SSH_CONFIG_LIMITS = { depth: 16, files: 32, bytes: 256 * 1024, hosts: 500 } as const;

/** A name `ssh` can only read as a host: no leading "-" (an option), no space, shell sign, "@", ":" or "/". */
export function sshAlias(name: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/.test(name) && !name.includes('\n');
}

/** Printable ASCII with no space and no leading "-": the only values shown. */
const shown = (value: string) => /^[\x21-\x7e]{1,255}$/.test(value) && !value.startsWith('-');

/** A line's words as ssh splits them: quotes, `\"` and `\\`, and "#" ends the line; null when a quote stays open. */
function words(text: string): string[] | null {
  const out: string[] = [];
  let word: string | null = null;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\\' && /["'\\]/.test(text[i + 1] ?? '')) word = (word ?? '') + text[++i]!;
    else if (quote) {
      if (c === quote) quote = '';
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= '';
    } else if (c === ' ' || c === '\t') {
      if (word !== null) out.push(word);
      word = null;
    } else if (c === '#' && word === null) break;
    else word = (word ?? '') + c;
  }
  if (quote) return null;
  if (word !== null) out.push(word);
  return out;
}

/** `*` and `?` only, as in ssh's patterns; written as a loop, so no pattern takes long. */
function matches(name: string, pattern: string): boolean {
  let n = 0;
  let p = 0;
  let star = -1;
  let from = 0;
  while (n < name.length) {
    if (pattern[p] === '*') {
      star = p++;
      from = n;
    } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n])) {
      n++;
      p++;
    } else if (star >= 0) {
      p = star + 1;
      n = ++from;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

const inside = (folder: string, path: string) => {
  const rel = relative(folder, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
};

/** By name, or by the public half beside it: a file that may be a private key is never opened. */
const maybeKey = (file: string) =>
  /^(id_|known_hosts|authorized_keys)|\.(pub|pem|key|ppk|p12)$|(rsa|dsa|ecdsa|ed25519)(_sk)?$/i.test(basename(file)) ||
  existsSync(file + '.pub');

/** An included file must be named as a config file: `config…`, `….conf`, `….config`, or anything in a `….d` folder. */
const namedAsConfig = (file: string) =>
  /^config|\.(conf|config)$/i.test(basename(file)) || /\.d$/i.test(basename(dirname(file)));

/** The text of a regular file, `large` when it has more than `most` bytes; throws when it cannot be opened. */
function readText(file: string, most: number): string | 'large' | null {
  // Not blocking on a pipe, not following a link put there after the check.
  const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return null;
    return stat.size > most ? 'large' : readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** A `Host` line's patterns; null for a `Match` rule, which is never evaluated and so never applies. */
type Block = { patterns: string[] | null };
type Key = 'hostname' | 'user' | 'port' | 'proxyjump';

function applies(block: Block, alias: string): boolean {
  let hit = false;
  for (const p of block.patterns ?? []) {
    if (p.startsWith('!')) {
      if (matches(alias, p.slice(1))) return false;
    } else hit ||= matches(alias, p);
  }
  return hit;
}

class Reader {
  readonly notes = new Set<SshConfigNote>();
  readonly names: { alias: string; when: Block[] }[] = [];
  readonly values: { key: Key; value: string; when: Block[] }[] = [];
  /** The files the config names as keys, wherever they lie: never opened. */
  private readonly keys = new Set<string>();
  private files = 0;
  private left: number = SSH_CONFIG_LIMITS.bytes;
  private readonly folder: string;
  private readonly realFolder: string;

  constructor(config: string) {
    this.folder = dirname(resolve(config));
    this.realFolder = realpathSync(this.folder);
  }

  parse(text: string, outer: Block[], depth: number): void {
    this.left -= Buffer.byteLength(text);
    let when = outer;
    const lines = text.split(/\r?\n/);
    for (const line of lines) {
      const file = /^\s*(?:IdentityFile|CertificateFile)(?:\s*=|\s)(.*)$/i.exec(line)?.[1];
      if (!file) continue;
      const key = relative(this.folder, this.path(words(file)?.[0] ?? ''));
      for (const folder of [this.folder, this.realFolder]) this.keys.add(resolve(folder, key).toLowerCase());
    }
    for (const line of lines) {
      if (/^\s*(#|$)/.test(line)) continue;
      const m = /^\s*([A-Za-z0-9]+)(?:\s*=|\s)(.*)$/.exec(line);
      if (!m) {
        this.notes.add('broken');
        continue;
      }
      const key = m[1]!.toLowerCase();
      if (!['host', 'match', 'include', 'hostname', 'user', 'port', 'proxyjump'].includes(key)) continue;
      const args = words(m[2]!);
      if (!args?.length) this.notes.add('broken');
      if (key === 'host') {
        const block = { patterns: args ?? [] };
        when = [...outer, block];
        for (const alias of block.patterns) {
          if (/[*?]|^!/.test(alias)) continue;
          if (sshAlias(alias)) this.names.push({ alias, when });
          else this.notes.add('name');
        }
      } else if (key === 'match') {
        const all = args?.length === 1 && args[0]!.toLowerCase() === 'all';
        if (!all) this.notes.add('match');
        when = all ? outer : [...outer, { patterns: null }];
      } else if (key === 'include') {
        for (const pattern of args ?? []) this.include(pattern, when, depth);
      } else if (args?.length) this.value(key as Key, args[0]!, when);
    }
  }

  private value(key: Key, value: string, when: Block[]): void {
    if (!shown(value) || (key === 'port' && !(/^\d{1,5}$/.test(value) && +value >= 1 && +value <= 65535)))
      this.notes.add('broken');
    else this.values.push({ key, value, when });
  }

  private path(name: string): string {
    return resolve(
      this.folder,
      name.replace(/^~(?=\/)/, () => dirname(this.folder)),
    );
  }

  private include(pattern: string, when: Block[], depth: number): void {
    const path = this.path(pattern);
    if (/^~|[[\]{}$%]/.test(pattern.replace(/^~\//, '')) || !inside(this.folder, path)) {
      this.notes.add('include');
      return;
    }
    for (const file of this.expand(relative(this.folder, path).split(sep))) {
      // By name first, so a key is not even looked for; then the file a link leads to.
      const allowed = (f: string) => namedAsConfig(f) && !maybeKey(f) && !this.keys.has(f.toLowerCase());
      if (allowed(file) && !existsSync(file)) continue;
      const real = allowed(file) ? realpathSync(file) : '';
      if (!real || !inside(this.realFolder, real) || !allowed(real)) {
        this.notes.add('include');
        continue;
      }
      if (depth >= SSH_CONFIG_LIMITS.depth || this.files >= SSH_CONFIG_LIMITS.files) {
        this.notes.add('limit');
        return;
      }
      this.files++;
      let text: string | null;
      try {
        text = readText(real, this.left);
      } catch {
        text = null;
      }
      if (text === null) this.notes.add('include');
      else if (text === 'large') this.notes.add('limit');
      else this.parse(text, when, depth + 1);
    }
  }

  /** The paths an Include names, one part at a time, so a pattern never lists a folder outside. */
  private expand(parts: string[]): string[] {
    let found = [this.folder];
    for (const part of parts) {
      if (!/[*?]/.test(part)) {
        found = found.map((d) => join(d, part));
        continue;
      }
      found = found.flatMap((d) => {
        try {
          if (!inside(this.realFolder, realpathSync(d))) {
            this.notes.add('include');
            return [];
          }
          return readdirSync(d)
            .filter((n) => (!n.startsWith('.') || part.startsWith('.')) && matches(n, part))
            .sort()
            .map((n) => join(d, n));
        } catch {
          return []; // Not a folder, or not there: ssh passes over it too.
        }
      });
    }
    return found;
  }

  hosts(): SshCandidate[] {
    const out = new Map<string, SshCandidate>();
    for (const { alias, when } of this.names) {
      if (out.has(alias)) continue;
      const known = new Map<Block, boolean>();
      const on = (blocks: Block[]) =>
        blocks.every((b) => {
          let hit = known.get(b);
          if (hit === undefined) known.set(b, (hit = applies(b, alias)));
          return hit;
        });
      if (!on(when)) continue;
      if (out.size >= SSH_CONFIG_LIMITS.hosts) {
        this.notes.add('limit');
        break;
      }
      const got: Partial<Record<Key, string>> = {};
      for (const v of this.values) if (got[v.key] === undefined && on(v.when)) got[v.key] = v.value;
      const host = (got.hostname ?? alias).replace(/%[h%]/g, (t) => (t === '%h' ? alias : '%'));
      const port = got.port && +got.port !== 22 ? `:${+got.port}` : '';
      const address = `${got.user ? got.user + '@' : ''}${port && host.includes(':') ? `[${host}]` : host}${port}`;
      const via = got.proxyjump && got.proxyjump.toLowerCase() !== 'none' ? { via: got.proxyjump } : {};
      out.set(alias, { alias, address, ...via });
    }
    return [...out.values()];
  }
}

/** Reads the config at `path` and the files it includes from its own folder. Never throws, never names a path. */
export function readSshConfig(path: string): SshConfigRead {
  const none = (state: 'missing' | 'unreadable'): SshConfigRead => ({ state, hosts: [], notes: [] });
  try {
    if (!existsSync(path)) return none('missing');
    const real = realpathSync(path);
    if (maybeKey(real)) return none('unreadable');
    const text = readText(real, SSH_CONFIG_LIMITS.bytes);
    if (text === null) return none('unreadable');
    const reader = new Reader(path);
    if (text === 'large') reader.notes.add('limit');
    else reader.parse(text, [], 0);
    const hosts = reader.hosts();
    return { state: 'ok', hosts, notes: [...reader.notes].sort() };
  } catch {
    return none('unreadable');
  }
}

const READ_MS = 3000;
const reads = new Map<string, Promise<SshConfigRead>>();

/**
 * The same in a thread of its own, so neither a slow disk nor a config made to be slow holds the service; what takes
 * longer than `ms` is given up. Requests at the same time share one read.
 */
export function readSshConfigApart(path: string, ms = READ_MS): Promise<SshConfigRead> {
  const running = reads.get(path);
  if (running) return running;
  const read = new Promise<SshConfigRead>((done) => {
    const worker = new Worker(new URL(import.meta.url), { execArgv: [], workerData: { nervSshConfig: path } });
    const end = (result: SshConfigRead) => {
      clearTimeout(late);
      reads.delete(path);
      done(result);
      // Not awaited: a read the disk holds cannot be interrupted.
      void worker.terminate();
    };
    const late = setTimeout(() => end({ state: 'unreadable', hosts: [], notes: ['limit'] }), ms);
    worker.once('message', end);
    worker.once('error', () => end({ state: 'unreadable', hosts: [], notes: [] }));
    worker.unref();
  });
  reads.set(path, read);
  return read;
}

const asked = isMainThread ? undefined : (workerData as { nervSshConfig?: unknown } | null)?.nervSshConfig;
if (typeof asked === 'string') parentPort!.postMessage(readSshConfig(asked));
