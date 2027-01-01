import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import { NODE_FLAGS } from './process-client.ts';
import { installSilentTimer, removeSilentTimer } from './silent-timer.ts';
import { readConfig, readToken } from './config.ts';
import { serviceSource } from './install-source.ts';
import { lifecycleDrained, type DrainOptions } from './update-drain.ts';
import { PROMOTION_MARKER_FILE } from './coordinator-promote.ts';
import { terminalEnds, type TerminalEnds } from './terminal-end.ts';
import { usesHostJob } from './terminal-launchd.ts';
import { stopAllowed } from './terminal-working.ts';
const ACTIONS = 'Use service install|start|stop|restart|status|uninstall|launcher.';
const label = 'io.nerv.agent',
  unit = 'nerv.service';
const unixServicePath = posix.join;
/** Pre-rename names: install replaces them; other actions still find them until then. */
const previous = { label: 'io.nodo.agent', unit: 'nodo.service' };
const xml = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);
const quoted = (s: string, command = false) =>
  '"' + s.replace(/[%\\"$]/g, (c) => (c === '%' ? '%%' : c === '$' ? (command ? '$$' : '$') : '\\' + c)) + '"';
const EPHEMERAL_NODE_RE = /(^|[\\/])fnm_multishells([\\/]|$)/i;

/**
 * B-539: Homebrew removes Cellar/<formula>/<version> on an upgrade and moves its opt/<formula> link to the new one, so
 * a new definition and launcher name the link; any other Node keeps its path.
 */
export function lastingNode(node: string): string {
  const link = node.replace(/\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/, '/opt/$1/bin/node');
  return existsSync(link) ? link : node;
}
/** B-539: the lifecycle's Node: the lasting one, unless the installed definition already names the versioned path. */
export function lifecycleNode(definition: string): string {
  const node = process.execPath;
  const lasting = lastingNode(node);
  if (lasting === node) return realpathSync(node);
  return existsSync(definition) && readFileSync(definition, 'utf8').includes(node) ? node : lasting;
}
/**
 * Resolves per-shell Node shims/junctions (such as fnm_multishells) to their
 * permanent executable path, or refuses if the path remains ephemeral.
 */
/** B-162-T02: a service log is rotated past this size; the newest LOG_KEEP rotated files are kept. */
export const LOG_MAX_BYTES = 10 * 1024 * 1024;
export const LOG_KEEP = 2;
/**
 * B-162-T02: rotates service.log and service-error.log past `maxBytes`. launchd (and the Windows task's redirect)
 * keep the file open, so it is copied to `.1` and truncated in place rather than renamed; older copies shift up and
 * the oldest past `keep` is dropped. Lines written between the copy and the truncate are lost: at most a moment's.
 */
export function rotateServiceLogs(home: string, maxBytes = LOG_MAX_BYTES, keep = LOG_KEEP): void {
  for (const name of ['service.log', 'service-error.log']) {
    const file = join(home, name);
    if (!existsSync(file) || statSync(file).size <= maxBytes) continue;
    for (let n = keep - 1; n >= 1; n--) if (existsSync(`${file}.${n}`)) renameSync(`${file}.${n}`, `${file}.${n + 1}`);
    copyFileSync(file, `${file}.1`);
    truncateSync(file, 0);
  }
}
export function resolveStableNodeExecutable(node: string): string {
  for (const value of [node]) if (/[\r\n\0]/.test(value)) throw new Error('Invalid service path.');
  let current = node;
  for (let hop = 0; hop < 8; hop++) {
    if (!existsSync(current)) break;
    const stat = lstatSync(current);
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(current);
      current = resolve(dirname(current), target);
      continue;
    }
    if (EPHEMERAL_NODE_RE.test(current)) {
      current = realpathSync(current);
    }
    break;
  }
  if (EPHEMERAL_NODE_RE.test(current)) {
    throw new Error(
      `Node executable "${node}" points to an ephemeral per-shell path (fnm_multishells). Run service install with a stable Node installation path.`,
    );
  }
  return current;
}

export function renderService(platform: string, home: string, root: string, node: string): string {
  for (const value of [home, root, node]) if (/[\r\n\0]/.test(value)) throw new Error('Invalid service path.');
  const stableNode = resolveStableNodeExecutable(node);
  const servicePath = platform === 'win32' ? win32.join : unixServicePath;
  const cli = servicePath(root, 'src/cli.ts');
  if (platform === 'darwin')
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${xml(stableNode)}</string>${NODE_FLAGS.map((f) => `<string>${f}</string>`).join('')}<string>${xml(cli)}</string><string>serve</string></array>
<key>WorkingDirectory</key><string>${xml(root)}</string>
<key>EnvironmentVariables</key><dict><key>NERV_HOME</key><string>${xml(home)}</string></dict>
<key>Umask</key><integer>63</integer>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>
<key>StandardOutPath</key><string>${xml(servicePath(home, 'service.log'))}</string>
<key>StandardErrorPath</key><string>${xml(servicePath(home, 'service-error.log'))}</string>
</dict></plist>\n`;
  if (platform === 'linux')
    return `[Unit]
Description=NERV Agency local personal agent
[Service]
Type=simple
WorkingDirectory=${root.replace(/%/g, '%%')}
Environment=${quoted('NERV_HOME=' + home)}
ExecStart=${quoted(stableNode, true)} ${NODE_FLAGS.join(' ')} ${quoted(cli, true)} serve
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
[Install]
WantedBy=default.target
`;
  if (platform === 'win32') return windowsTaskXml(home, root, windowsServiceUser(process.env));
  throw new Error('Services support macOS, Linux and Windows only.');
}
/** The account the logon task runs as. A local account is COMPUTERNAME\\user: an SSH session on a workgroup machine reports
 * USERDOMAIN=WORKGROUP, which names no account, so schtasks refused the task (B-082). Keep any other USERDOMAIN for
 * domain and Entra ID accounts, including SSH sessions where USERDNSDOMAIN is absent. */
export function windowsServiceUser(env: Record<string, string | undefined>): string {
  const user = env.USERNAME ?? '';
  const userDomain = env.USERDOMAIN?.trim();
  const domain = userDomain && userDomain.toUpperCase() !== 'WORKGROUP' ? userDomain : env.COMPUTERNAME;
  return domain && user ? `${domain}\\${user}` : user;
}
/** Windows (F-037): the Task Scheduler name, and the launcher and task files kept in the data home. */
export const WINDOWS_TASK = 'NERV Agency';
export const winPath = (s: string) => {
  if (/["\r\n\0]/.test(s)) throw new Error('Invalid service path.');
  return s;
};
/** The hidden launcher: sets NERV_HOME, starts serve with every Node flag, appends its output to the data home's logs,
    and hands serve's exit code back, so Task Scheduler's restart-on-failure sees a crash. No console window opens. */
export function windowsLauncher(home: string, root: string, node: string): string {
  const cli = win32.join(winPath(root), 'src', 'cli.ts');
  const stableNode = resolveStableNodeExecutable(winPath(node));
  // cmd /c strips the outer pair of quotes; inside, each path keeps its own. VBScript then doubles every quote once.
  const command = `cmd /d /c ""${stableNode}" ${NODE_FLAGS.join(' ')} "${cli}" serve >> "${win32.join(home, 'service.log')}" 2>> "${win32.join(home, 'service-error.log')}""`;
  return hiddenLauncher(
    'NERV Agency launcher for Task Scheduler. Generated by service install; removed by service uninstall.',
    home,
    root,
    command,
  );
}
/** A script for Task Scheduler that runs `command` with no window and hands its exit code back. */
export function hiddenLauncher(about: string, home: string, root: string, command: string): string {
  const vbs = (text: string) => '"' + text.replace(/"/g, '""') + '"';
  return [
    `' ${about}`,
    'Set sh = CreateObject("WScript.Shell")',
    `sh.Environment("PROCESS")("NERV_HOME") = ${vbs(winPath(home))}`,
    `sh.CurrentDirectory = ${vbs(winPath(root))}`,
    `WScript.Quit sh.Run(${vbs(command)}, 0, True)`,
    '',
  ].join('\r\n');
}
/** B-169: the marker that makes a `nerv` launcher ours; a file without it is never overwritten or removed. */
const LAUNCHER_MARKER = 'Generated by nerv service install; kept current by service move and nerv update.';
/**
 * B-169-T02: the `nerv` command of an installed base: the same Node, flags and src/cli.ts as the service, with its
 * NERV_HOME, so a shell command never runs another checkout than the service.
 */
export function renderLauncher(platform: string, home: string, root: string, node: string): string {
  for (const value of [home, root, node]) if (/[\r\n\0]/.test(value)) throw new Error('Invalid service path.');
  const stableNode = resolveStableNodeExecutable(node);
  if (platform === 'win32') {
    // In a .cmd file a % starts a variable even inside quotes, so it is doubled; winPath refuses a quote.
    const cmd = (s: string) => winPath(s).replace(/%/g, '%%');
    const cli = win32.join(root, 'src', 'cli.ts');
    return [
      '@echo off',
      `rem NERV Agency command. ${LAUNCHER_MARKER}`,
      `set "NERV_HOME=${cmd(home)}"`,
      `"${cmd(stableNode)}" ${NODE_FLAGS.join(' ')} "${cmd(cli)}" %*`,
      '',
    ].join('\r\n');
  }
  if (platform !== 'darwin' && platform !== 'linux') throw new Error('Services support macOS, Linux and Windows only.');
  const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return [
    '#!/bin/sh',
    `# NERV Agency command. ${LAUNCHER_MARKER}`,
    `export NERV_HOME=${sh(home)}`,
    `exec ${sh(stableNode)} ${NODE_FLAGS.join(' ')} ${sh(posix.join(root, 'src/cli.ts'))} "$@"`,
    '',
  ].join('\n');
}
/** B-169: ~/.local/bin/nerv on macOS and Linux (no sudo); %USERPROFILE%\.nerv\bin\nerv.cmd on Windows. */
export function launcherPath(platform: string, userHome: string): string {
  return platform === 'win32'
    ? win32.join(userHome, '.nerv', 'bin', 'nerv.cmd')
    : posix.join(userHome, '.local', 'bin', 'nerv');
}
/** Ours when it is a plain file with the marker; a link (an old `npm link`) or any other file is foreign. */
const launcherOwned = (path: string): boolean | undefined => {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return undefined;
  return stat.isFile() && readFileSync(path, 'utf8').includes(LAUNCHER_MARKER);
};
/** Writes the launcher when absent or ours and different; a `nerv` that is not ours is left as it was. */
export function writeLauncher(path: string, content: string): 'written' | 'unchanged' | 'foreign' {
  const owned = launcherOwned(path);
  if (owned === false) return 'foreign';
  if (owned && readFileSync(path, 'utf8') === content) return 'unchanged';
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, content, { mode: 0o755 });
  renameSync(temporary, path);
  return 'written';
}
/** Removes the launcher only when it is ours. */
function removeLauncher(path: string): 'removed' | 'absent' | 'foreign' {
  const owned = launcherOwned(path);
  if (owned === undefined) return 'absent';
  if (!owned) return 'foreign';
  unlinkSync(path);
  return 'removed';
}
/**
 * B-169-T02: brings the `nerv` launcher in line with the service after install, start, update or move, or removes it
 * on uninstall. It never fails the operation: a foreign `nerv` or a write error comes back as a line to show.
 */
export function syncLauncher(
  platform: string,
  context: { userHome: string; home: string; source: string; node: string },
  remove = false,
): string[] {
  const path = launcherPath(platform, context.userHome);
  // A Windows path on macOS or Linux (a test fixture) would land in the working folder under a backslashed name.
  if (!isAbsolute(path)) return [`The nerv command was not updated: ${path} is not an absolute path on this machine.`];
  try {
    const result = remove
      ? removeLauncher(path)
      : writeLauncher(path, renderLauncher(platform, context.home, context.source, context.node));
    return result === 'foreign' ? [`${path} is not NERV's launcher; left as it was.`] : [];
  } catch (error) {
    return [`The nerv command at ${path} was not updated: ${error instanceof Error ? error.message : String(error)}`];
  }
}
/**
 * B-169-T03 (`nerv doctor`): whether the first `nerv` on PATH is the launcher for the installed copy; otherwise what is
 * wrong and the one command that fixes it. The write command runs by full path, since `nerv` itself may be the problem.
 */
export function launcherCheck(
  platform: string,
  context: { userHome: string; home: string; source: string; node: string; pathEnv: string },
): { ok: true; path: string } | { ok: false; warning: string; fix: string } {
  const path = launcherPath(platform, context.userHome);
  const cli =
    platform === 'win32' ? win32.join(context.source, 'src', 'cli.ts') : posix.join(context.source, 'src/cli.ts');
  const q = (s: string) => (platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`);
  const write = `${platform === 'win32' ? `set ${q('NERV_HOME=' + context.home)} &&` : `NERV_HOME=${q(context.home)}`} ${q(context.node)} ${NODE_FLAGS.join(' ')} ${q(cli)} service launcher`;
  const owned = launcherOwned(path);
  if (owned === undefined)
    return { ok: false, warning: `The nerv command is missing: no launcher at ${path}.`, fix: write };
  if (!owned)
    return {
      ok: false,
      warning: `${path} is not NERV's launcher (an old npm link or another file); it may run another checkout.`,
      fix: `${platform === 'win32' ? 'del' : 'rm'} ${q(path)} && ${write}`,
    };
  const content = readFileSync(path, 'utf8');
  if (!content.includes(cli) || !content.includes(context.home))
    return { ok: false, warning: `${path} does not run the installed copy ${context.source}.`, fix: write };
  const folder = platform === 'win32' ? win32.dirname(path) : posix.dirname(path);
  const separator = platform === 'win32' ? ';' : ':';
  const name = platform === 'win32' ? win32.basename(path) : 'nerv';
  const join_ = platform === 'win32' ? win32.join : posix.join;
  const found = context.pathEnv
    .split(separator)
    .filter(Boolean)
    .map((dir) => join_(dir, name))
    .find((candidate) => existsSync(candidate));
  if (found === path) return { ok: true, path };
  return {
    ok: false,
    warning: found
      ? `nerv on PATH is ${found}, not the launcher ${path}; it may run another checkout.`
      : `${folder} is not on PATH, so the shell does not find the launcher ${path}.`,
    fix:
      platform === 'win32'
        ? `[Environment]::SetEnvironmentVariable('Path', '${folder};' + [Environment]::GetEnvironmentVariable('Path', 'User'), 'User')`
        : `export PATH="${folder}:$PATH"`,
  };
}
/** The logon task: starts at this user's logon, least privilege, no time limit, restarted every minute if serve stops
    with an error, never a second copy. It runs the hidden launcher with wscript; no credential is stored in it. */
export function windowsTaskXml(home: string, root: string, user: string, once?: { launcher: string }): string {
  const launcher = once?.launcher ?? win32.join(winPath(home), 'nerv-service.vbs');
  const who = user ? `<UserId>${xml(user)}</UserId>` : '';
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>NERV Agency ${once ? 'updater' : 'local personal agent'}</Description></RegistrationInfo>
  <Triggers>${once ? '' : `<LogonTrigger><Enabled>true</Enabled>${who}</LogonTrigger>`}</Triggers>
  <Principals><Principal id="Author">${who}<LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>${once ? '' : '\n    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>'}
    <StartWhenAvailable>true</StartWhenAvailable>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>wscript.exe</Command><Arguments>//B //Nologo "${xml(launcher)}"</Arguments><WorkingDirectory>${xml(winPath(root))}</WorkingDirectory></Exec></Actions>
</Task>
`;
}
/** F-117-T03 review: the marker `nerv service stop` leaves in the data home; `nerv service start` and install remove it. */
export const SERVICE_STOPPED = 'service-stopped';
/** B-619: printed after `nerv service stop` when a NERV of this data home still answers. */
export const HAND_STARTED_RUNNING =
  'The service is stopped, but a NERV started by hand still runs: end it with Ctrl+C in its terminal.';
const STOP_SETTLE_MS = 5_000;
const STOP_POLL_MS = 250;
const STOP_PROBE_TIMEOUT_MS = 500;

export interface StopCheckOptions {
  /** Maximum time to wait for a just-stopped service to stop answering (default 5 s). */
  deadlineMs?: number;
  /** Delay between polls while it still answers (default 250 ms). */
  intervalMs?: number;
  /** Per-probe timeout (default 500 ms). */
  timeoutMs?: number;
  /** Output writer when a hand-started NERV still runs (default stderr). */
  say?: (line: string) => void;
}

/** Whether a NERV of `home` still answers `/api/status` with `home`'s admin token. */
async function nervAnswers(home: string, timeoutMs = STOP_PROBE_TIMEOUT_MS): Promise<boolean> {
  if (!existsSync(join(home, 'config.json')) && !existsSync(join(home, 'token'))) return false;
  let port: number;
  let token: string;
  try {
    port = readConfig(home).port;
    token = readToken(home);
  } catch {
    return false;
  }
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) {
      await r.body?.cancel();
      return true;
    }
    const busy =
      r.status === 503 && ((await r.json().catch(() => null)) as { waiting?: unknown } | null)?.waiting === true;
    if (!r.bodyUsed) await r.body?.cancel();
    return busy;
  } catch {
    return false;
  }
}

/** Waits briefly for a just-stopped service to exit; returns true if a NERV of `home` still answers after the bound. */
async function stillRunningAfterStop(home: string, options: StopCheckOptions = {}): Promise<boolean> {
  const deadlineMs = options.deadlineMs ?? STOP_SETTLE_MS;
  const intervalMs = options.intervalMs ?? STOP_POLL_MS;
  const timeoutMs = options.timeoutMs ?? STOP_PROBE_TIMEOUT_MS;
  const deadline = Date.now() + deadlineMs;
  for (;;) {
    if (!(await nervAnswers(home, timeoutMs))) return false;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return true;
    await new Promise((done) => setTimeout(done, Math.min(intervalMs, remaining)));
  }
}

/**
 * `nerv service <action>`. F-226-T02: stop and uninstall wait for the running coding jobs, with no new one starting,
 * instead of ending them with the service (owner 2026-12-14: running agent work is never killed). F-174-T72: both end
 * every terminal of the Coding page; a restart waits for the jobs too, and leaves the terminals. B-619: after `stop`,
 * reports if a NERV of this data home still answers (started by hand) and returns false so the CLI exits non-zero.
 */
export async function serviceCommand(
  action: string,
  home: string,
  run: (action: string, home: string) => void = service,
  options: DrainOptions = { agents: stopAllowed(home) },
  ends: TerminalEnds = terminalEnds(home),
  stopCheck: StopCheckOptions = {},
): Promise<boolean> {
  const say = stopCheck.say ?? ((line: string) => console.error(line));
  const work = async () => {
    const forGood = action === 'uninstall';
    if (action === 'stop' || forGood) await ends.before();
    run(action, home);
    if (action === 'stop' || forGood) await ends.after(forGood);
    if (action === 'stop' && (await stillRunningAfterStop(home, stopCheck))) {
      say(HAND_STARTED_RUNNING);
      return false;
    }
    return true;
  };
  // F-016-T17: mid-promotion no command opens the store (the swap may leave no nerv.sqlite), so the stop runs as is.
  if (existsSync(join(home, PROMOTION_MARKER_FILE))) return work();
  // F-174-T51: on a host of their own the terminals go on through a restart, so nothing is asked.
  const { agents, ...rest } = options;
  const asks = agents && !(action === 'restart' && usesHostJob(home));
  return lifecycleDrained(home, action === 'restart' ? 'stop' : action, work, { ...rest, ...(asks && { agents }) });
}
export function service(action: string, home: string): void {
  const platform = process.platform;
  // F-117: the install folder once it holds NERV, otherwise this checkout.
  const root = serviceSource({ userHome: homedir() });
  // B-169-T03: the fix `nerv doctor` names for a missing or stale `nerv` command; the service itself is not touched.
  if (action === 'launcher') return reportLauncher(platform, home, root);
  if (platform === 'win32') {
    windowsService(action, home, root);
    return;
  }
  if (platform !== 'darwin' && platform !== 'linux') throw new Error('Services support macOS and Linux only.');
  const directory =
    platform === 'darwin'
      ? join(homedir(), 'Library/LaunchAgents')
      : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd/user');
  const file = (names: { label: string; unit: string }) =>
    join(directory, platform === 'darwin' ? names.label + '.plist' : names.unit);
  const domain = `gui/${process.getuid?.()}`;
  const run = (program: string, args: string[], allowFailure = false) => {
    const result = spawnSync(program, args, { stdio: 'inherit' });
    if (!allowFailure && (result.error || result.status !== 0))
      throw new Error(`${program} failed; inspect service status and logs.`);
  };
  const current = { label, unit },
    legacy = !existsSync(file(current)) && existsSync(file(previous));
  const names = legacy && action !== 'install' ? previous : current;
  const path = file(names);
  if (action === 'install') {
    if (!existsSync(join(home, 'config.json')) || !existsSync(join(home, 'token')))
      throw new Error('Run init first: installed services require persistent config and token files.');
    readConfig(home);
    readToken(home);
    if (!existsSync(join(root, 'dist/web/browser/index.html')))
      throw new Error('Run npm run build before service install.');
    mkdirSync(directory, { recursive: true });
    if (existsSync(path)) throw new Error('Service file exists. Uninstall it explicitly before reinstalling.');
    if (legacy) {
      // replace the pre-rename Nodo service so two schedulers never run
      if (platform === 'darwin') run('launchctl', ['bootout', domain + '/' + previous.label], true);
      else run('systemctl', ['--user', 'disable', '--now', previous.unit], true);
      unlinkSync(file(previous));
      console.log(`Replaced the previous Nodo service: ${file(previous)}`);
    }
    writeFileSync(path, renderService(platform, home, root, lastingNode(process.execPath)), {
      flag: 'wx',
      mode: 0o600,
    });
    rmSync(join(home, SERVICE_STOPPED), { force: true });
    if (platform === 'darwin') {
      run('launchctl', ['bootstrap', domain, path]);
      // F-256-T30: the look from outside NERV, a timer of its own, so a stopped service is still seen.
      const node = resolveStableNodeExecutable(lastingNode(process.execPath));
      installSilentTimer(directory, home, root, node, domain, run);
    } else {
      run('systemctl', ['--user', 'daemon-reload']);
      run('systemctl', ['--user', 'enable', '--now', unit]);
    }
    console.log(`Service installed: ${path}`);
    reportLauncher(platform, home, root);
    return;
  }
  if (!['start', 'stop', 'restart', 'status', 'uninstall'].includes(action)) throw new Error(ACTIONS);
  if (!existsSync(path)) throw new Error('NERV Agency service is not installed.');
  // F-117-T03 review: a stop by the owner is remembered, so nerv update never starts the service again on its own.
  if (action === 'stop' || action === 'uninstall')
    writeFileSync(join(home, SERVICE_STOPPED), new Date().toISOString() + '\n');
  if (action === 'start') rmSync(join(home, SERVICE_STOPPED), { force: true });
  if (platform === 'darwin') {
    if (action === 'status') run('launchctl', ['print', domain + '/' + names.label]);
    if (action === 'uninstall') run('launchctl', ['bootout', domain + '/' + names.label], true);
    if (action === 'uninstall') removeSilentTimer(directory, domain, run);
    if (action === 'stop') {
      const target = domain + '/' + names.label;
      const { status } = spawnSync('launchctl', ['bootout', target], { stdio: 'inherit' });
      // F-174-T72: one that is not loaded (113) is stopped already, so what comes after a stop still happens.
      if (status !== 0 && spawnSync('launchctl', ['print', target], { stdio: 'ignore' }).status !== 113)
        throw new Error('launchctl failed; inspect service status and logs.');
    }
    if (action === 'start') run('launchctl', ['bootstrap', domain, path]);
    if (action === 'restart') run('launchctl', ['kickstart', '-k', domain + '/' + names.label]);
  } else {
    if (action === 'uninstall') run('systemctl', ['--user', 'disable', '--now', names.unit]);
    else run('systemctl', ['--user', action, names.unit]);
  }
  if (action === 'uninstall') {
    unlinkSync(path);
    if (platform === 'linux') run('systemctl', ['--user', 'daemon-reload']);
    for (const line of syncLauncher(platform, launcherContext(home, root), true)) console.log(line);
    console.log('Service removed; reminders and credentials retained.');
  }
}
/** Windows (F-037): the logon task through schtasks; the launcher and the task's XML live in the data home. */
function windowsService(action: string, home: string, root: string): void {
  const run = (args: string[], allowFailure = false) => {
    const r = spawnSync('schtasks', args, { stdio: allowFailure ? 'pipe' : 'inherit', windowsHide: true });
    if (!allowFailure && (r.error || r.status !== 0))
      throw new Error(`schtasks ${args[0]} failed; see the message above.`);
    return r.status === 0;
  };
  const exists = () => run(['/Query', '/TN', WINDOWS_TASK], true);
  const launcher = join(home, 'nerv-service.vbs'),
    task = join(home, 'nerv-task.xml');
  if (action === 'install') {
    if (!existsSync(join(home, 'config.json')) || !existsSync(join(home, 'token')))
      throw new Error('Run init first: installed services require persistent config and token files.');
    readConfig(home);
    readToken(home);
    if (!existsSync(join(root, 'dist/web/browser/index.html')))
      throw new Error('Run npm run build before service install.');
    if (exists())
      throw new Error(
        `The "${WINDOWS_TASK}" task exists. Uninstall it explicitly before reinstalling: service uninstall`,
      );
    writeFileSync(launcher, windowsLauncher(home, root, process.execPath), { mode: 0o600 });
    // schtasks reads task XML as UTF-16 with a byte-order mark.
    writeFileSync(task, Buffer.from('\ufeff' + renderService('win32', home, root, process.execPath), 'utf16le'), {
      mode: 0o600,
    });
    run(['/Create', '/TN', WINDOWS_TASK, '/XML', task]);
    const started = run(['/Run', '/TN', WINDOWS_TASK], true);
    console.log(
      `Service installed: the "${WINDOWS_TASK}" task starts NERV Agency at your logon${started ? ' and is starting now' : ''}. Logs: ${join(home, 'service.log')}`,
    );
    reportLauncher('win32', home, root);
    return;
  }
  if (!['start', 'stop', 'restart', 'status', 'uninstall'].includes(action)) throw new Error(ACTIONS);
  if (!exists()) throw new Error('NERV Agency service is not installed.');
  if (action === 'status') run(['/Query', '/TN', WINDOWS_TASK, '/V', '/FO', 'LIST']);
  if (action === 'stop' || action === 'restart' || action === 'uninstall') {
    stopRunning(home);
    run(['/End', '/TN', WINDOWS_TASK], true);
  }
  if (action === 'start' || action === 'restart') run(['/Run', '/TN', WINDOWS_TASK]);
  if (action === 'uninstall') {
    run(['/Delete', '/TN', WINDOWS_TASK, '/F']);
    for (const f of [launcher, task]) if (existsSync(f)) unlinkSync(f);
    for (const line of syncLauncher('win32', launcherContext(home, root), true)) console.log(line);
    console.log('Service removed; reminders and credentials retained.');
  }
}
const launcherContext = (home: string, source: string) => ({
  userHome: homedir(),
  home,
  source,
  node: lastingNode(process.execPath),
});
/** B-169-T02: writes the `nerv` launcher after `service install` and says where it is, or what to add to PATH. */
function reportLauncher(platform: string, home: string, root: string): void {
  const notes = syncLauncher(platform, launcherContext(home, root));
  const path = launcherPath(platform, homedir()),
    folder = platform === 'win32' ? win32.dirname(path) : posix.dirname(path);
  if (!notes.length) console.log(`The nerv command: ${path}`);
  for (const line of notes) console.log(line);
  if (!notes.length && !(process.env.PATH ?? '').split(delimiter).includes(folder))
    console.log(
      platform === 'win32'
        ? `${folder} is not on PATH; add it with: [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';${folder}', 'User')`
        : `${folder} is not on PATH; add this line to your shell profile: export PATH="${folder}:$PATH"`,
    );
}
/** Asks the running service to stop as Ctrl+C would (POST /api/stop, admin token) and waits until its port is free. */
function stopRunning(home: string): void {
  const { port } = readConfig(home);
  const token = readToken(home);
  const script =
    `fetch('http://127.0.0.1:${port}/api/stop',{method:'POST',headers:{authorization:'Bearer '+process.env.T}}).then(()=>{},()=>{});` +
    `(async()=>{for(let i=0;i<60;i++){try{await fetch('http://127.0.0.1:${port}/api/status',{signal:AbortSignal.timeout(500)});}catch{return;}await new Promise(r=>setTimeout(r,250));}process.exitCode=1;})();`;
  // A child Node keeps the token out of argv (it travels in the environment of that one process only).
  const r = spawnSync(process.execPath, ['-e', script], {
    env: { ...process.env, T: token },
    stdio: 'ignore',
    windowsHide: true,
  });
  if (r.status !== 0) console.error('NERV Agency did not stop within 15 s; ending the task anyway.');
}
