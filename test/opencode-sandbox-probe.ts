// B-491-T02: whether this machine has an OS sandbox an opencode job can start under (macOS Seatbelt, Linux bubblewrap).
import { spawnSync } from 'node:child_process';

export function hasSandbox(): boolean {
  if (process.platform === 'darwin')
    return spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0;
  if (process.platform === 'linux') return spawnSync('bwrap', ['--dev-bind', '/', '/', 'true']).status === 0;
  return false;
}
