/**
 * F-174-T26 (docs/decisions/coding-remote-hosts.md, section 4): the folders and files of a saved SSH host, read-only,
 * over the system's own `sftp` in batch mode, one connection for each look, ended with it. `ssh` alone signs in and judges
 * the host key. A place is a host by its label and starts in the home folder there; nothing above it opens, no link is
 * followed, and what is closed by name on this Mac is closed there (src/files.ts).
 *
 * The commands go in on stdin, never in the arguments. `sftp` only writes a file it can seek in, so no pipe (tried with
 * OpenSSH 10.5): a file goes through one that has lost its name before a byte arrives and is gone with its number.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { open, unlink, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { redactFile } from './coding-job-output.ts';
import { closedByName, readable } from './file-names.ts';
import { byName, FilesRefused } from './files.ts';
import type { FileListing, FilePlace, FileRead } from './files-view.ts';
import type { SshHost } from './ssh-hosts-limits.ts';
import { hostKeyTrouble } from './ssh-terminal.ts';

/** The largest file that opens. */
export const MAX_REMOTE = 2 * 1024 * 1024;
const MAX_LISTED = 1000;
/** Of a folder's listing no more is read; what came by then is shown. */
const MAX_OUTPUT = 2 * 1024 * 1024;
const MAX_WORDS = 64 * 1024;
const LOOK_MS = 20_000;
const MAX_BUSY = 6;
const PLACE = 'ssh:';
export const isRemote = (place: unknown): boolean => typeof place === 'string' && place.startsWith(PLACE);

const OPTIONS = [
  'BatchMode=yes',
  'ConnectTimeout=10',
  'ForwardAgent=no',
  'ClearAllForwardings=yes',
  'ControlMaster=no',
].flatMap((option) => ['-o', option]);
export const sftpCommand = (alias: string): string[] => ['sftp', '-q', '-b', '-', ...OPTIONS, alias];

/** Control characters end a command; the others hide or reorder what the owner reads. */
const ODD = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\ufffd]/u;
/** Whether a path from the home folder there may be shown. */
const may = (path: string): boolean => {
  if (path === '') return true;
  const parts = path.split('/');
  return (
    path.length <= 4096 &&
    !ODD.test(path) &&
    parts.every((p) => p !== '' && !p.startsWith('.')) &&
    parts[0]!.toLowerCase() !== 'library' &&
    !closedByName(path)
  );
};
/** As `sftp` reads a word: a star in quotes is a star; a dash in front would be an option. */
const word = (path: string): string => `"${(path.startsWith('-') ? `./${path}` : path).replaceAll(/[\\"]/g, '\\$&')}"`;

type Entry = FileListing['entries'][number];
const KINDS: Record<string, Entry['kind']> = { '-': 'file', 'd': 'folder', 'l': 'link' };
const ROW = /^([-dlbcps])\S{9,10}\s+\S+\s+\S+\s+\S+\s+(\d+) ([A-Z][a-z]{2})\s+(\d{1,2})\s+(\d{4}|\d{2}:\d{2}) (.+)$/;
const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';
/** Only once the whole line has arrived. */
const HERE = /^Remote working directory: (.*)\n/gm;
const DAY_MS = 86_400_000;

/** `sftp` writes the hour in place of the year for a day of the last half year. */
function dayOf(month: string, day: string, last: string, now = new Date()): string {
  const m = MONTHS.indexOf(month) / 3;
  let year = last.includes(':') ? now.getFullYear() : Number(last);
  if (last.includes(':') && new Date(year, m, Number(day)).getTime() > now.getTime() + DAY_MS) year--;
  return [year, m + 1, day].map((n) => String(n).padStart(2, '0')).join('-');
}

interface Look {
  home?: string;
  at?: string;
  entries: Entry[];
  /**
   * Each line of the listing is a whole row, with a name of its own. A name there may hold a line break, and what
   * follows it reads as a row; it may even look like the end, but not with the folder's path: no name holds a slash.
   */
  plain: boolean;
}
/** What the first commands said: the home folder, the folder asked for as it really is, and its entries. */
function readLook(said: string): Look {
  const [home, at, end] = [...said.matchAll(HERE)];
  const entries: Entry[] = [];
  const lines = at ? said.slice(at.index + at[0].length, end?.index).split('\n') : [];
  // `sftp` repeats each command before its answer.
  if (lines[0] === 'sftp> ls -ln') lines.shift();
  if (lines.at(-1) === '') lines.pop();
  if (lines.at(-1) === 'sftp> pwd') lines.pop();
  let plain = at !== undefined && end?.[1] === at[1];
  const names = new Set<string>();
  for (const line of lines) {
    const [, type, size, month, day, last, name] = ROW.exec(line) ?? [];
    if (!type || !name) {
      plain = false;
      continue;
    }
    if (names.has(name)) plain = false;
    names.add(name);
    const kind = KINDS[type];
    // A pipe or a device: not shown.
    if (!kind) continue;
    entries.push({ name, kind, ...(kind === 'file' && { size: Number(size) }), day: dayOf(month!, day!, last!) });
  }
  return { home: home?.[1], at: at?.[1], entries, plain };
}

/** As a disk reads a name that tells neither capitals nor the two ways to write an accent apart. */
const loose = (name: string): string => name.normalize('NFC').toLowerCase();
/** Whether such a disk would take the name for that of something here that is no file. */
const mistaken = (entries: readonly Entry[], name: string): boolean =>
  entries.some((e) => e.name !== name && e.kind !== 'file' && loose(e.name) === loose(name));

/** Why `sftp` ended, by what it and `ssh` wrote; the words themselves go nowhere. */
function trouble(words: string, code: number | null): FilesRefused {
  if (hostKeyTrouble(words)) return new FilesRefused('host-key');
  if (/Permission denied \(|Too many authentication failures/.test(words)) return new FilesRefused('host-sign-in');
  if (code === 255 || code === null) return new FilesRefused('host-silent');
  return new FilesRefused(/Permission denied/.test(words) ? 'host-unread' : 'gone');
}

export interface RemoteFilesDeps {
  hosts: () => readonly SshHost[];
  /** The guard of the terminals: what the owner's SSH config starts runs behind it too. */
  guard: (command: string[]) => string[];
  env: Record<string, string>;
  temp?: string;
  ms?: number;
}

export class RemoteFiles {
  private readonly deps: RemoteFilesDeps;
  private readonly waiting = new Map<string, Promise<FileListing | FileRead>>();
  constructor(deps: RemoteFilesDeps) {
    this.deps = deps;
  }

  /** The top of the tree; nothing connects for it. */
  places(): FilePlace[] {
    return this.deps.hosts().map(({ label }) => ({ id: PLACE + label, label, group: 'hosts' as const }));
  }

  /** Lists a folder or reads a file. The same look is taken once at a time. */
  look(what: 'list' | 'read', { place, path }: Record<string, unknown>): Promise<FileListing | FileRead> {
    const key = JSON.stringify([what, place, path]);
    const running = this.waiting.get(key);
    if (running) return running;
    const answer = this.take(what, place, path);
    this.waiting.set(key, answer);
    const forget = () => this.waiting.delete(key);
    answer.then(forget, forget);
    return answer;
  }

  private async take(what: 'list' | 'read', place: unknown, path: unknown): Promise<FileListing | FileRead> {
    const host = this.deps.hosts().find((h) => PLACE + h.label === place);
    if (!host) throw new FilesRefused('gone');
    if (typeof path !== 'string' || !may(path) || (what === 'read' && !path)) throw new FilesRefused('not-shown');
    if (this.waiting.size >= MAX_BUSY) throw new FilesRefused('host-silent');
    if (what === 'list') return this.list(host, path);
    const cut = path.lastIndexOf('/');
    return this.read(host, path.slice(0, Math.max(0, cut)), path.slice(cut + 1));
  }

  private async list(host: SshHost, path: string): Promise<FileListing> {
    const { entries, at, cut } = await this.session(host, path);
    const shown = entries.filter((e) => !e.name.includes('/') && may(path ? `${path}/${e.name}` : e.name));
    const rank = { folder: 0, file: 1, link: 2 };
    shown.sort((a, b) => rank[a.kind] - rank[b.kind] || byName(a.name, b.name));
    return { entries: shown.slice(0, MAX_LISTED), more: cut || shown.length > MAX_LISTED, at };
  }

  private async read(host: SshHost, folder: string, name: string): Promise<FileRead> {
    const at = join(this.deps.temp ?? tmpdir(), `nerv-${randomUUID()}`);
    const file = await open(at, 'wx+', 0o600);
    try {
      await unlink(at);
      let found: Entry | undefined;
      let sure = true;
      await this.session(host, folder, file, ({ entries, plain }) => {
        found = entries.find((e) => e.name === name);
        sure = plain && !mistaken(entries, name);
        if (!sure) return '';
        return found?.kind === 'file' && found.size! <= MAX_REMOTE ? `get ${word(name)} /dev/fd/3\n` : '';
      });
      if (!sure) throw new FilesRefused('listing');
      if (!found) throw new FilesRefused('gone');
      if (found.kind === 'link') throw new FilesRefused('link');
      if (found.kind === 'folder') return { name, missing: 'binary' };
      // It may have grown since it was listed.
      const got = (await file.stat()).size;
      const size = Math.max(found.size!, got);
      if (size > MAX_REMOTE) return { name, missing: 'large', size };
      const bytes = Buffer.alloc(got);
      let read = 0;
      for (let n = -1; n !== 0 && read < got; read += n) n = (await file.read(bytes, read, got - read, read)).bytesRead;
      const text = readable(bytes.subarray(0, read));
      return text === undefined ? { name, missing: 'binary', size: got } : { name, ...redactFile(text) };
    } finally {
      await file.close();
    }
  }

  /**
   * One connection: goes to `path` and lists it. `then` may add a command once the entries are known, whose file goes
   * to `into`.
   */
  private session(
    host: SshHost,
    path: string,
    into?: FileHandle,
    then?: (look: Look) => string,
  ): Promise<{ entries: Entry[]; at: string; cut: boolean }> {
    const [program, ...args] = this.deps.guard(sftpCommand(host.alias));
    return new Promise((done, fail) => {
      const child = spawn(program!, args, {
        env: {
          ...this.deps.env,
          SSH_ASKPASS_REQUIRE: 'never',
          // Names as they are written there, and months as `ROW` reads them.
          LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8',
        },
        detached: true,
        stdio: ['pipe', 'pipe', 'pipe', ...(into ? [into.fd] : [])],
      });
      const [stdin, stdout, stderr] = [child.stdin!, child.stdout!, child.stderr!];
      const out: Buffer[] = [];
      let length = 0;
      let words = '';
      let asked = false;
      let cut = false;
      let late = false;
      // The whole group: `ssh` is a program of its own.
      const stop = () => {
        try {
          if (child.pid) process.kill(-child.pid, 'SIGKILL');
        } catch {
          /* gone already */
        }
      };
      const timer = setTimeout(() => {
        late = true;
        stop();
      }, this.deps.ms ?? LOOK_MS);
      const grown = setInterval(async () => {
        const size = await into?.stat().then(
          (s) => s.size,
          () => 0,
        );
        if (!size || size <= MAX_REMOTE) return;
        cut = true;
        stop();
      }, 100);
      const over = () => {
        clearTimeout(timer);
        clearInterval(grown);
      };
      const said = () => Buffer.concat(out).toString();
      stdout.on('data', (data: Buffer) => {
        if (cut) return;
        out.push(data);
        length += data.length;
        if (length > MAX_OUTPUT) {
          cut = true;
          stop();
        } else if (!asked && [...said().matchAll(HERE)].length >= 3) {
          asked = true;
          stdin.end(then?.(readLook(said())) ?? '');
        }
      });
      stderr.on('data', (data: Buffer) => {
        if (words.length < MAX_WORDS) words += String(data);
      });
      // It may end before it has read them all.
      stdin.on('error', () => {});
      stdin.write(`pwd\ncd ${word(path || '.')}\npwd\nls -ln\npwd\n`);
      child.once('error', () => {
        over();
        fail(new FilesRefused('host-silent'));
      });
      child.once('close', (code) => {
        over();
        const { home, at, entries } = readLook(said());
        const straight = path ? `${home === '/' ? '' : home}/${path}` : home;
        if (at !== undefined && at !== straight) fail(new FilesRefused('link'));
        else if (at !== undefined && (cut || code === 0)) done({ entries, at, cut });
        else fail(late ? new FilesRefused('host-silent') : trouble(words, code));
      });
    });
  }
}
