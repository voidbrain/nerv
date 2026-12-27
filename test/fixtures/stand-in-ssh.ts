/**
 * F-174-T25: a stand-in for `ssh`, for the terminals over SSH: a shell script named `ssh` in a folder of its own, first on
 * the PATH it returns. It reaches no network and reads no SSH file. What it says is what OpenSSH 10.5 says in that case;
 * names are under .invalid and the keys are invented. By the host asked for:
 * - `lab.invalid` connects once the file `up` is there, and its link drops when `drop` is;
 * - `new.invalid` has a key nobody trusted: it is refused, until the file `trusted` is there;
 * - `changed.invalid` answers with another key than the one known.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { HostEvent, HostLink, HostRequest } from '../../src/terminals.ts';

export const FINGERPRINT = 'SHA256:inventedFingerprintForTheTestsOnly000000000';
const OTHER = 'SHA256:anotherInventedFingerprint00000000000000000';
export const HOSTS = [
  { label: 'Lab', alias: 'lab.invalid' },
  { label: 'New box', alias: 'new.invalid' },
  { label: 'Old box', alias: 'changed.invalid' },
];

const script = (dir: string) => `#!/bin/sh
cd '${dir}' || exit 1
echo "$*" >> calls
verbose=
for word in "$@"; do [ "$word" = -v ] && verbose=1; host=$word; done
refuse() { echo 'Host key verification failed.' >&2; exit 255; }
if [ "$host" = new.invalid ] && [ ! -f trusted ]; then
  [ -n "$verbose" ] && { echo 'debug1: Connecting to new.invalid port 22.' >&2; echo 'debug1: Server host key: ssh-ed25519 ${FINGERPRINT}' >&2; }
  refuse
fi
if [ "$host" = changed.invalid ]; then
  [ -n "$verbose" ] && echo 'debug1: Server host key: ssh-ed25519 ${OTHER}' >&2
  echo '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@' >&2
  echo '@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @' >&2
  echo '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@' >&2
  refuse
fi
echo '** WARNING: connection is not using a post-quantum key exchange algorithm.' >&2
while [ ! -f up ]; do sleep 0.05; done
printf 'remote> '
while [ ! -f drop ]; do sleep 0.05; done
echo 'client_loop: send disconnect: Broken pipe' >&2
exit 255
`;

export function standInSsh() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-stand-in-ssh-'));
  writeFileSync(join(dir, 'ssh'), script(dir), { mode: 0o755 });
  return {
    path: [dir, '/usr/bin', '/bin'].join(delimiter),
    /** Puts down or takes away one of the files above. */
    set: (name: 'up' | 'drop' | 'trusted', on = true) =>
      on ? writeFileSync(join(dir, name), '') : rmSync(join(dir, name), { force: true }),
    /** Each start's words, in order. */
    calls: () =>
      existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : ([] as string[]),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** A terminal host that runs the command itself on plain pipes, so the program is real where node-pty is not there. */
export function pipeHost(hear: (event: HostEvent) => void): HostLink {
  const running = new Map<string, ChildProcess>();
  return {
    send(m: HostRequest) {
      if (m.type === 'close') running.get(m.id)?.kill('SIGKILL');
      if (m.type !== 'open') return;
      const { id } = m;
      const child = spawn(m.command[0]!, m.command.slice(1), {
        cwd: m.cwd,
        env: m.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      running.set(id, child);
      for (const from of [child.stdout, child.stderr])
        from.on('data', (data: Buffer) =>
          hear({ type: 'data', id, data: Buffer.from(String(data).replace(/\n/g, '\r\n')) }),
        );
      child.once('spawn', () => hear({ type: 'opened', id }));
      child.once('close', (code) => {
        running.delete(id);
        hear({ type: 'exit', id, code: code ?? 0 });
      });
    },
    stop: async () => {
      for (const child of running.values()) child.kill('SIGKILL');
      hear({ type: 'gone' });
    },
  };
}
