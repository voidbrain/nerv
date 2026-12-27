// F-174-T25: a terminal over SSH from the service's side, with a stand-in `ssh` program (test/fixtures/stand-in-ssh.ts):
// connecting until the other side answers, a dropped link, an unknown host key with its fingerprint, a changed one. The
// owner alone trusts a key: no start of ssh says otherwise. Names under .invalid, invented keys.
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { hostKeyTrouble, readHostKey } from '../src/ssh-terminal.ts';
import { startTerminalHost } from '../src/terminal-host.ts';
import { Terminals, type StartHost } from '../src/terminals.ts';
import { FINGERPRINT, HOSTS, pipeHost, standInSsh } from './fixtures/stand-in-ssh.ts';

function base(t: TestContext, startHost: StartHost = pipeHost) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-ssh-terminal-')));
  const ssh = standInSsh();
  const ends: { exitCode: number | null }[] = [];
  const guarded: string[][] = [];
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: '~', path: home }],
    record: { open: async () => 'sortie', close: async (end) => void ends.push(end) },
    startHost,
    guard: (command) => {
      guarded.push(command);
      return command;
    },
    sshHosts: () => HOSTS,
    env: { PATH: ssh.path, HOME: home, SSH_AUTH_SOCK: '/invented/agent.sock', NERV_TOKEN: 'invented-secret' },
  });
  t.after(async () => {
    await terminals.stop();
    ssh.remove();
    rmSync(home, { recursive: true, force: true });
  });
  const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
    for (const end = Date.now() + 15_000; !(await ok()); await new Promise((done) => setTimeout(done, 20)))
      if (Date.now() > end) throw new Error(`Timed out: ${what}`);
  };
  const open = async (host: string) => (await terminals.open({ host }, 'dashboard')).id;
  const ended = (id: string) =>
    until(async () => !(await terminals.list()).terminals.some((x) => x.id === id), 'the terminal ends');
  return { terminals, ssh, ends, guarded, until, open, ended };
}
/** Nothing NERV starts lets ssh take a key by itself, ask for a password, or pass on the agent. */
const strict = (calls: string[]) => {
  for (const line of calls) {
    assert.doesNotMatch(line, /StrictHostKeyChecking|UserKnownHostsFile|GlobalKnownHostsFile|accept-new/i, line);
    assert.match(line, /BatchMode=yes/);
    assert.match(line, /ForwardAgent=no/);
  }
};

/** The stand-in is a shell script. */
const script = { skip: process.platform === 'win32' && 'no shell scripts on Windows' };

const connects = async (t: TestContext, startHost?: StartHost) => {
  const b = base(t, startHost);
  const id = await b.open('Lab');
  await b.until(() => b.ssh.calls().length === 1, 'ssh starts');
  // Its own warning, before the other side answered, does not count.
  await new Promise((done) => setTimeout(done, 700));
  const connecting = async () => (await b.terminals.list()).terminals[0]?.connecting;
  assert.equal(await connecting(), true, 'connecting');
  b.ssh.set('up');
  await b.until(async () => (await connecting()) === undefined, 'open once the other side answers');
  b.ssh.set('drop');
  await b.ended(id);
  const { hostKeys } = await b.terminals.list();
  assert.equal(hostKeys, undefined, 'a dropped link says nothing of a key');
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(b.ssh.calls().length, 1, 'nothing connects again by itself');
  assert.deepEqual(
    b.ends.map((e) => e.exitCode),
    [255],
  );
  strict(b.ssh.calls());
};

test(
  'F-174-T25: connecting until the other side answers; a dropped link ends it, and nothing reconnects',
  script,
  (t) => connects(t),
);

test(
  'F-174-T25: the same in a real terminal',
  { skip: process.platform === 'darwin' ? false : 'node-pty ships no Linux program' },
  (t) => connects(t, startTerminalHost),
);

test(
  'F-174-T25: an unknown host key stops the connection, with its fingerprint, until the owner trusted it',
  script,
  async (t) => {
    const b = base(t);
    const id = await b.open('New box');
    await b.ended(id);
    assert.deepEqual((await b.terminals.list()).hostKeys, [
      { id, label: 'New box', alias: 'new.invalid', state: 'unknown', type: 'ED25519', fingerprint: FINGERPRINT },
    ]);
    const calls = b.ssh.calls();
    assert.equal(calls.length, 2, 'the terminal, and one look at the key');
    assert.match(calls[1]!, /PreferredAuthentications=none/, 'the look signs in nowhere');
    strict(calls);
    assert.equal(b.guarded.length, 2, 'the look runs behind the same guard');
    assert.equal(b.ends.length, 1);
    // Trusted by the owner, in a terminal of theirs: the next one connects.
    b.ssh.set('trusted');
    b.ssh.set('up');
    const again = await b.open('New box');
    await b.until(async () => (await b.terminals.list()).terminals[0]?.connecting === undefined, 'connected');
    assert.ok((await b.terminals.list()).terminals.some((x) => x.id === again));
  },
);

test(
  'F-174-T25: a changed host key is told as changed, without a look and without a fingerprint to trust',
  script,
  async (t) => {
    const b = base(t);
    const id = await b.open('Old box');
    await b.ended(id);
    assert.deepEqual((await b.terminals.list()).hostKeys, [
      { id, label: 'Old box', alias: 'changed.invalid', state: 'changed' },
    ]);
    assert.equal(b.ssh.calls().length, 1);
  },
);

test('F-174-T25: which words of ssh are about a host key', () => {
  assert.equal(hostKeyTrouble('Host key verification failed.\r\n'), 'unknown');
  assert.equal(
    hostKeyTrouble(
      'No ED25519 host key is known for x.invalid and you have requested strict checking.\r\nHost key verification failed.',
    ),
    'unknown',
  );
  assert.equal(
    hostKeyTrouble('@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\r\nHost key verification failed.\r\n'),
    'changed',
  );
  assert.equal(
    hostKeyTrouble('@       WARNING: REVOKED HOST KEY DETECTED!               @\r\nHost key verification failed.'),
    'changed',
  );
  assert.equal(hostKeyTrouble('x@lab.invalid: Permission denied (publickey).\r\n'), undefined);
  assert.equal(hostKeyTrouble('ssh: connect to host lab.invalid port 22: Operation timed out\r\n'), undefined);
});

test('F-174-T25: the fingerprint is the one of the host asked for, or none', () => {
  const key = (n: string) => `debug1: Server host key: ssh-ed25519 SHA256:${n.repeat(43)}\r\n`;
  const failed = 'Host key verification failed.\r\n';
  assert.deepEqual(readHostKey(key('a') + failed), { type: 'ED25519', fingerprint: `SHA256:${'a'.repeat(43)}` });
  // Through a jump host: its key, known, comes first.
  assert.equal(readHostKey(key('a') + key('b') + failed)?.fingerprint, `SHA256:${'b'.repeat(43)}`);
  // The jump host's own key is the unknown one: ssh never saw the other.
  assert.equal(readHostKey(key('a') + failed + 'Connection closed by UNKNOWN port 65535\r\n'), undefined);
  assert.equal(
    readHostKey(key('a') + failed + 'kex_exchange_identification: Connection closed by remote host\r\n'),
    undefined,
  );
  // It was trusted meanwhile, or nothing answered.
  assert.equal(readHostKey(key('a') + 'debug1: Authentications that can continue: publickey\r\n'), undefined);
  assert.equal(readHostKey('ssh: connect to host lab.invalid port 22: Operation timed out\r\n'), undefined);
});
