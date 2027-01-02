/**
 * F-256-T30: the timer that starts `nerv silent-look` every hour, apart from NERV's own service, so a stopped NERV is still
 * seen: a launchd agent on macOS, a task of the Task Scheduler on Windows. `nerv silent-look on` and `service install` set
 * it, `off` and `service uninstall` remove it. It never touches the service.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { serviceSource } from './install-source.ts';
import { NODE_FLAGS } from './process-client.ts';
import {
  hiddenLauncher,
  lastingNode,
  resolveStableNodeExecutable,
  serviceCommand,
  windowsServiceUser,
  windowsTaskXml,
  winPath,
} from './service.ts';

const LABEL = 'io.nerv.silent-look';
const TASK = 'NERV silent look';
const escape = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

export interface TimerPlace {
  home: string;
  root: string;
  node: string;
  /** Where the definition goes: the launch agents on macOS, NERV's data home on Windows. */
  directory: string;
  /** launchd's `gui/<uid>`. */
  domain: string;
  /** The Windows account the task runs as. */
  user: string;
}

export interface SilentTimer {
  files: { path: string; body: string | Buffer }[];
  load: string[][];
  /** It fails when there is nothing to remove, which is fine. */
  unload: string[][];
}

/** The timer of this platform; null where there is none yet (Linux). */
export function silentTimer(platform: string, p: TimerPlace): SilentTimer | null {
  for (const value of [p.home, p.root, p.node]) if (/[\r\n\0]/.test(value)) throw new Error('Invalid service path.');
  if (platform === 'darwin') {
    const path = posix.join(p.directory, LABEL + '.plist');
    const words = [p.node, ...NODE_FLAGS, posix.join(p.root, 'src/cli.ts'), 'silent-look'];
    const body = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${LABEL}</string>
<key>ProgramArguments</key><array>${words.map((w) => `<string>${escape(w)}</string>`).join('')}</array>
<key>WorkingDirectory</key><string>${escape(p.root)}</string>
<key>EnvironmentVariables</key><dict><key>NERV_HOME</key><string>${escape(p.home)}</string></dict>
<key>Umask</key><integer>63</integer>
<key>StartInterval</key><integer>3600</integer>
<key>StandardOutPath</key><string>${escape(posix.join(p.home, 'silent-look.log'))}</string>
<key>StandardErrorPath</key><string>${escape(posix.join(p.home, 'silent-look.log'))}</string>
</dict></plist>\n`;
    return {
      files: [{ path, body }],
      load: [['launchctl', 'bootstrap', p.domain, path]],
      unload: [['launchctl', 'bootout', `${p.domain}/${LABEL}`]],
    };
  }
  if (platform !== 'win32') return null;
  const launcher = win32.join(winPath(p.directory), 'nerv-silent-look.vbs');
  const task = win32.join(p.directory, 'nerv-silent-look.xml');
  const log = win32.join(p.home, 'silent-look.log');
  const cli = win32.join(winPath(p.root), 'src', 'cli.ts');
  const command = `cmd /d /c ""${winPath(p.node)}" ${NODE_FLAGS.join(' ')} "${cli}" silent-look >> "${log}" 2>&1"`;
  const about = 'NERV look from outside, for Task Scheduler. Written by nerv silent-look on.';
  const hourly =
    '<TimeTrigger><Repetition><Interval>PT1H</Interval><StopAtDurationEnd>false</StopAtDurationEnd></Repetition>' +
    '<StartBoundary>2026-01-01T00:00:00</StartBoundary><Enabled>true</Enabled></TimeTrigger>';
  const xml = windowsTaskXml(p.home, p.root, p.user, { launcher })
    .replace('<Triggers></Triggers>', `<Triggers>${hourly}</Triggers>`)
    .replace('NERV Agency updater', 'NERV look from outside');
  return {
    files: [
      { path: launcher, body: hiddenLauncher(about, p.home, p.root, command) },
      // schtasks reads task XML as UTF-16 with a byte-order mark.
      { path: task, body: Buffer.from('\ufeff' + xml, 'utf16le') },
    ],
    load: [['schtasks', '/Create', '/TN', TASK, '/XML', task, '/F']],
    unload: [['schtasks', '/Delete', '/TN', TASK, '/F']],
  };
}

/** Sets the timer of this machine, in place of an older one, or removes it; what it answers is for the owner. */
export function setSilentTimer(on: boolean, home: string): string {
  const mac = process.platform === 'darwin';
  const timer = silentTimer(process.platform, {
    home,
    root: serviceSource({ userHome: homedir() }),
    node: mac ? lastingNode(process.execPath) : resolveStableNodeExecutable(process.execPath),
    directory: mac ? posix.join(homedir(), 'Library/LaunchAgents') : home,
    domain: `gui/${process.getuid?.()}`,
    user: windowsServiceUser(process.env),
  });
  if (!timer) return 'The look from outside NERV has no timer on this system: only on macOS and Windows.';
  const run = ([program, ...args]: string[]) =>
    spawnSync(program!, args, { stdio: 'ignore', windowsHide: true }).status;
  for (const step of timer.unload) run(step);
  if (!on) {
    for (const { path } of timer.files) if (existsSync(path)) rmSync(path);
    return 'The look from outside NERV is off on this machine.';
  }
  for (const { path, body } of timer.files) {
    mkdirSync((mac ? posix : win32).dirname(path), { recursive: true });
    writeFileSync(path, body, { mode: 0o600 });
  }
  for (const step of timer.load)
    if (run(step) !== 0) return `The look from outside NERV could not be set: ${step[0]} refused its timer.`;
  return 'A look from outside NERV runs every hour on this machine, and tells you here when NERV is silent.';
}

/** `nerv service <action>`: the look from outside comes with the service and goes with it. The exit code. */
export async function serviceWithTimer(action: string, home: string): Promise<0 | 1> {
  if (!(await serviceCommand(action, home))) return 1;
  if (action === 'install' || action === 'uninstall') console.log(setSilentTimer(action === 'install', home));
  return 0;
}
