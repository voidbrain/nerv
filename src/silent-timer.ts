/**
 * F-256-T30: the timer of the Mac that starts `nerv silent-look` every hour, outside NERV's own service, so a stopped NERV
 * is still seen. macOS only: a launchd agent of its own, installed and removed with the service (src/service.ts).
 */
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { NODE_FLAGS } from './process-client.ts';

export const SILENT_TIMER_LABEL = 'io.nerv.silent-look';
const escape = (s: string) =>
  s.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]!);

/** The launchd definition; `node` is the lasting path of Node already. */
export function renderSilentTimer(platform: string, home: string, root: string, node: string): string {
  if (platform !== 'darwin') throw new Error('The look from outside runs from a timer of macOS.');
  for (const value of [home, root, node]) if (/[\r\n\0]/.test(value)) throw new Error('Invalid service path.');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${SILENT_TIMER_LABEL}</string>
<key>ProgramArguments</key><array><string>${escape(node)}</string>${NODE_FLAGS.map((f) => `<string>${f}</string>`).join('')}<string>${escape(posix.join(root, 'src/cli.ts'))}</string><string>silent-look</string></array>
<key>WorkingDirectory</key><string>${escape(root)}</string>
<key>EnvironmentVariables</key><dict><key>NERV_HOME</key><string>${escape(home)}</string></dict>
<key>Umask</key><integer>63</integer>
<key>RunAtLoad</key><true/><key>StartInterval</key><integer>3600</integer>
<key>StandardOutPath</key><string>${escape(posix.join(home, 'silent-look.log'))}</string>
<key>StandardErrorPath</key><string>${escape(posix.join(home, 'silent-look-error.log'))}</string>
</dict></plist>\n`;
}

type Run = (program: string, args: string[], allowFailure?: boolean) => void;

/** Writes the timer beside the service's definition and loads it; one loaded before is replaced. */
export function installSilentTimer(
  directory: string,
  home: string,
  root: string,
  node: string,
  domain: string,
  run: Run,
): void {
  const file = join(directory, SILENT_TIMER_LABEL + '.plist');
  writeFileSync(file, renderSilentTimer('darwin', home, root, node), { mode: 0o600 });
  run('launchctl', ['bootout', domain + '/' + SILENT_TIMER_LABEL], true);
  run('launchctl', ['bootstrap', domain, file]);
}

/** Unloads the timer and removes its definition; nothing to do when it was never installed. */
export function removeSilentTimer(directory: string, domain: string, run: Run): void {
  const file = join(directory, SILENT_TIMER_LABEL + '.plist');
  if (!existsSync(file)) return;
  run('launchctl', ['bootout', domain + '/' + SILENT_TIMER_LABEL], true);
  rmSync(file, { force: true });
}
