/**
 * F-174-T72: macOS launchd job and versioned copy for the standalone terminal host
 * (docs/decisions/terminal-host-job.md). Used only for the default data folder (~/.nerv) on macOS;
 * any other NERV_HOME or OS keeps the pipe child (src/terminal-host.ts).
 */
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { macProbes, type RunProgram } from './apps-state.ts';
import { writeWhole } from './apps.ts';
import { HOST_SERVER_FLAG } from './terminal-host-server.ts';

export const TERMINAL_HOST_LABEL = 'com.voidbrain.nerv-terminals';
export const HOST_FILES = ['src/terminal-channel.ts', 'src/terminal-pty.ts', 'src/terminal-host-server.ts'] as const;
const BOOTOUT_LIMIT_MS = 10_000;
/** A copy, or what a start that broke off left of one. */
const HOST_DIR_RE = /^host-[0-9a-f]{16}(\.tmp-\w+)?$/;

export const terminalsDir = (home: string): string => join(home, 'terminals');
export const hostSocketPath = (home: string): string => join(terminalsDir(home), 'host.sock');
export const hostSecretPath = (home: string): string => join(terminalsDir(home), 'secret');
export const hostPlistPath = (home: string): string => join(terminalsDir(home), 'agent.plist');

const real = (path: string): string => (existsSync(path) ? realpathSync(path) : resolve(path));
const xml = (v: string): string =>
  v.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/**
 * Only the default data folder (~/.nerv) on macOS uses the standalone launchd job. The home comes from the user's
 * account, not from HOME: a service with an invented HOME must never reach the owner's host.
 */
export function usesHostJob(home: string, options: { platform?: NodeJS.Platform; userHome?: string } = {}): boolean {
  if ((options.platform ?? process.platform) !== 'darwin') return false;
  const userHome = options.userHome ?? userInfo().homedir;
  return real(home) === real(join(userHome, '.nerv'));
}

function collectFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) collectFiles(full, out);
    else if (st.isFile()) out.push(full);
  }
  return out;
}

function hashHostInputs(sourceRoot: string): string {
  const hash = createHash('sha256');
  for (const rel of HOST_FILES) {
    const full = join(sourceRoot, rel);
    hash.update(`file:${rel}\0`);
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  const ptyRoot = join(sourceRoot, 'node_modules', 'node-pty');
  if (existsSync(ptyRoot)) {
    for (const full of collectFiles(ptyRoot)) {
      const rel = relative(sourceRoot, full).replaceAll('\\', '/');
      const mode = statSync(full).mode & 0o111;
      hash.update(`pty:${rel}:${mode}\0`);
      hash.update(readFileSync(full));
      hash.update('\0');
    }
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Copies the host's source files and node-pty into terminals/host-<hash>/ via a temporary folder and atomic rename,
 * so an update that replaces the install folder never disturbs a running host and a half copy is never used.
 */
export function prepareHostCopy(home: string, sourceRoot: string): { folder: string; entry: string; version: string } {
  const dir = terminalsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const version = hashHostInputs(sourceRoot);
  const folder = join(dir, `host-${version}`);
  const entry = join(folder, 'src', 'terminal-host-server.ts');
  if (existsSync(entry)) return { folder, entry, version };

  const tmp = mkdtempSync(join(dir, `host-${version}.tmp-`));
  try {
    for (const rel of HOST_FILES) {
      const dest = join(tmp, rel);
      mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
      copyFileSync(join(sourceRoot, rel), dest);
    }
    // Keep ESM resolution self-contained inside ~/.nerv/terminals/host-<hash>/.
    writeFileSync(join(tmp, 'package.json'), '{"type":"module"}\n', { mode: 0o600 });
    const ptySrc = join(sourceRoot, 'node_modules', 'node-pty');
    if (existsSync(ptySrc)) {
      mkdirSync(join(tmp, 'node_modules'), { recursive: true, mode: 0o700 });
      cpSync(ptySrc, join(tmp, 'node_modules', 'node-pty'), { recursive: true, dereference: false });
    }
    try {
      renameSync(tmp, folder);
    } catch (e) {
      if (existsSync(entry)) rmSync(tmp, { recursive: true, force: true });
      else throw e;
    }
    return { folder, entry, version };
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** Removes old versioned copies when no host runs from them. */
export function cleanOldHostCopies(home: string, activeFolder?: string): void {
  const dir = terminalsDir(home);
  if (!existsSync(dir)) return;
  const keep = activeFolder ? real(activeFolder) : undefined;
  for (const name of readdirSync(dir)) {
    if (!HOST_DIR_RE.test(name)) continue;
    const full = join(dir, name);
    if (keep && real(full) === keep) continue;
    rmSync(full, { recursive: true, force: true });
  }
}

export function renderHostPlist(options: {
  label: string;
  node: string;
  entry: string;
  workingDir: string;
  socketPath: string;
  secretPath: string;
  userHome: string;
  pathEnv: string;
}): string {
  for (const value of Object.values(options)) {
    if (/[\r\n\0]/.test(value)) throw new Error('Invalid terminal host plist value.');
  }
  const args = [options.node, options.entry, HOST_SERVER_FLAG, options.socketPath, options.secretPath];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(options.label)}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key><string>${xml(options.workingDir)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>${xml(options.pathEnv)}</string>
    <key>HOME</key><string>${xml(options.userHome)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>Umask</key><integer>63</integer>
</dict>
</plist>
`;
}

export interface HostJobState {
  loaded: boolean;
  pid?: number;
  path?: string;
  args: string[];
}

export async function askHostJob(
  run: RunProgram = macProbes.run,
  uid = process.getuid?.() ?? -1,
  label = TERMINAL_HOST_LABEL,
): Promise<HostJobState> {
  const { status, out } = await run('/bin/launchctl', ['print', `gui/${uid}/${label}`]);
  if (status === 113) return { loaded: false, args: [] };
  if (status !== 0) throw new Error('launchd did not say whether the terminal host runs.');
  const pid = /^\tpid = (\d+)$/m.exec(out)?.[1];
  const path = /^\tpath = (.+)$/m.exec(out)?.[1];
  const argsBlock = /^\targuments = \{\n((?:\t\t.*\n)*)\t\}$/m.exec(out)?.[1] ?? '';
  return {
    loaded: true,
    ...(pid ? { pid: Number(pid) } : {}),
    ...(path ? { path } : {}),
    args: argsBlock
      .split('\n')
      .filter(Boolean)
      .map((line) => line.slice(2)),
  };
}

export async function bootoutHostJob(
  run: RunProgram = macProbes.run,
  uid = process.getuid?.() ?? -1,
  label = TERMINAL_HOST_LABEL,
  pause: (ms: number) => Promise<unknown> = (ms) => wait(ms, undefined, { ref: false }),
  timeoutMs = BOOTOUT_LIMIT_MS,
): Promise<boolean> {
  const state = await askHostJob(run, uid, label);
  if (!state.loaded) return true;
  await run('/bin/launchctl', ['bootout', `gui/${uid}/${label}`]).catch(() => ({ status: -1, out: '' }));
  const end = Date.now() + timeoutMs;
  for (;;) {
    const now = await askHostJob(run, uid, label).catch((): HostJobState => ({ loaded: true, args: [] }));
    if (!now.loaded) return true;
    if (Date.now() >= end) return false;
    await pause(100);
  }
}

export interface EnsureHostJobOptions {
  home: string;
  sourceRoot: string;
  label?: string;
  node?: string;
  uid?: number;
  userHome?: string;
  pathEnv?: string;
  run?: RunProgram;
  pause?: (ms: number) => Promise<unknown>;
}

/**
 * Ensures the launchd job runs: with a live process it joins without bootout;
 * loaded without a process it calls bootout first, then prepares the copy and bootstraps.
 */
export async function ensureHostJob(
  options: EnsureHostJobOptions,
): Promise<
  { started: false; pid: number; args: string[] } | { started: true; folder: string; entry: string; version: string }
> {
  const run = options.run ?? macProbes.run;
  const uid = options.uid ?? process.getuid?.() ?? -1;
  const label = options.label ?? TERMINAL_HOST_LABEL;
  const pause = options.pause ?? ((ms: number) => wait(ms, undefined, { ref: false }));

  let state = await askHostJob(run, uid, label);
  if (state.loaded && state.pid !== undefined) {
    return { started: false, pid: state.pid, args: state.args };
  }
  if (state.loaded) {
    // A job that finished stays loaded and a second bootstrap would fail.
    await run('/bin/launchctl', ['bootout', `gui/${uid}/${label}`]).catch(() => ({ status: -1, out: '' }));
    const end = Date.now() + BOOTOUT_LIMIT_MS;
    while (state.loaded) {
      state = await askHostJob(run, uid, label).catch((): HostJobState => ({ loaded: true, args: [] }));
      if (state.loaded && state.pid !== undefined) return { started: false, pid: state.pid, args: state.args };
      if (!state.loaded) break;
      if (Date.now() >= end) throw new Error('launchd did not let go of the previous terminal host.');
      await pause(100);
    }
  }

  const copy = prepareHostCopy(options.home, options.sourceRoot);
  cleanOldHostCopies(options.home, copy.folder);
  const plistPath = hostPlistPath(options.home);
  const plist = renderHostPlist({
    label,
    node: options.node ?? process.execPath,
    entry: copy.entry,
    workingDir: copy.folder,
    socketPath: hostSocketPath(options.home),
    secretPath: hostSecretPath(options.home),
    userHome: options.userHome ?? homedir(),
    pathEnv: options.pathEnv ?? process.env.PATH ?? '/usr/bin:/bin',
  });
  writeWhole(plistPath, plist, 0o600);

  const boot = await run('/bin/launchctl', ['bootstrap', `gui/${uid}`, plistPath]);
  if (boot.status !== 0) {
    const after = await askHostJob(run, uid, label).catch((): HostJobState => ({ loaded: false, args: [] }));
    if (after.loaded && after.pid !== undefined) return { started: false, pid: after.pid, args: after.args };
    throw new Error('launchd did not load the terminal host.');
  }
  return { started: true, ...copy };
}
