/**
 * F-174-T26: a stand-in for `sftp` and what is "on the other computer": a script named `sftp` in a folder of its own,
 * first on the PATH it returns. It reaches no network and reads no SSH file: for `lab.invalid` it runs the system's own
 * `sftp` straight on its server program (`-D`), in an invented home folder. The others fail with OpenSSH's words:
 * - `new.invalid` has a key nobody trusted; `closed.invalid` takes none of the owner's keys;
 * - `slow.invalid` never answers.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

export const HOSTS = [
  { label: 'Lab', alias: 'lab.invalid' },
  { label: 'New box', alias: 'new.invalid' },
  { label: 'Closed box', alias: 'closed.invalid' },
  { label: 'Slow box', alias: 'slow.invalid' },
];
const SERVERS = ['/usr/libexec/sftp-server', '/usr/lib/openssh/sftp-server', '/usr/lib/ssh/sftp-server'];

const script = (dir: string, server: string) => `#!/bin/sh
echo "$*" >> '${dir}/calls'
for host in "$@"; do :; done
case "$host" in
  lab.invalid) cd '${dir}/home' && exec /usr/bin/sftp -q -b - -D '${server}' ;;
  new.invalid) echo 'Host key verification failed.' >&2 ;;
  closed.invalid) echo 'ann@closed.invalid: Permission denied (publickey).' >&2 ;;
  slow.invalid) echo $$ > '${dir}/slow'; sleep 600 ;;
esac
echo 'Connection closed' >&2
exit 255
`;

export function standInSftp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-stand-in-sftp-')));
  const server = SERVERS.find((path) => existsSync(path));
  if (!server) throw new Error('No sftp-server program here: install OpenSSH.');
  const home = join(dir, 'home');
  mkdirSync(home);
  writeFileSync(join(dir, 'sftp'), script(dir, server), { mode: 0o755 });
  return {
    path: [dir, '/usr/bin', '/bin'].join(delimiter),
    /** The home folder on the other computer. */
    home,
    put: (path: string, text: string | Buffer = 'invented\n') => {
      mkdirSync(dirname(join(home, path)), { recursive: true });
      writeFileSync(join(home, path), text);
    },
    calls: () =>
      existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n') : ([] as string[]),
    /** The process that never answers. */
    slow: () => (existsSync(join(dir, 'slow')) ? Number(readFileSync(join(dir, 'slow'), 'utf8')) : undefined),
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
