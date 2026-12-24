// F-174-T24: the reader of ~/.ssh/config (docs/decisions/coding-remote-hosts.md, section 2). Every file here is invented
// and lives in a temporary folder; the owner's own ~/.ssh is never opened. Addresses are the documentation ranges.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { readSshConfig, readSshConfigApart, SSH_CONFIG_LIMITS, sshAlias } from '../src/ssh-config.ts';

let root = '';
let ssh = '';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'nerv-ssh-config-'));
  ssh = join(root, '.ssh');
  mkdirSync(ssh);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (name: string, text: string) => {
  const file = join(ssh, name);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const read = (text?: string) => {
  if (text !== undefined) put('config', text);
  return readSshConfig(join(ssh, 'config'));
};
const names = (r: { hosts: { alias: string }[] }) => r.hosts.map((h) => h.alias);

describe('the hosts of an SSH config', () => {
  it('offers each named Host with its address, and no wildcard one', () => {
    const r = read(
      [
        '# invented',
        'Host lab',
        '  HostName 192.0.2.10',
        '  User tester',
        '  Port 2222',
        'Host plain',
        'Host *.example.org rack? !lab',
        '  User nobody',
        'Host one two',
        '  HostName=%h.example.com',
        '  ProxyJump lab',
        'Host *',
        '  User fallback',
        '  Port 22',
      ].join('\r\n'),
    );
    assert.deepEqual(r, {
      state: 'ok',
      hosts: [
        { alias: 'lab', address: 'tester@192.0.2.10:2222' },
        { alias: 'plain', address: 'fallback@plain' },
        { alias: 'one', address: 'fallback@one.example.com', via: 'lab' },
        { alias: 'two', address: 'fallback@two.example.com', via: 'lab' },
      ],
      notes: [],
    });
  });

  it('takes the first value found, as ssh does, and lines before any Host count for all', () => {
    const r = read('User first\nHost a\n User second\n HostName 2001:db8::1\n Port 2200\nHost a\n Port 9\n');
    assert.deepEqual(r.hosts, [{ alias: 'a', address: 'first@[2001:db8::1]:2200' }]);
  });

  it('a name its own line excludes is not offered', () => {
    assert.deepEqual(names(read('Host a !a b\n')), ['b']);
  });

  it('reads quotes, = and comments, in any letter case', () => {
    const r = read('HOST "quoted" # a comment\n  hostname = "192.0.2.7"\n  UsEr "te\\"st"\n');
    assert.deepEqual(r.hosts, [{ alias: 'quoted', address: 'te"st@192.0.2.7' }]);
  });

  it('a broken line is left out and said; the rest is read', () => {
    const r = read(
      'Host "open\n  HostName 192.0.2.1\nHost ok\n  Port 99999\n  HostName 192.0.2.2\n???\n\u0000\u0001\n',
    );
    assert.deepEqual(r.hosts, [{ alias: 'ok', address: '192.0.2.2' }]);
    assert.deepEqual(r.notes, ['broken']);
  });

  it('a name that could be an ssh option, a command or an address with a scheme is never offered', () => {
    const r = read('Host -oProxyCommand=x "a b" a;b $(x) ../up user@host ftp://h caf\u00e9 \u202egnp good_1.x-y\n');
    assert.deepEqual(names(r), ['good_1.x-y']);
    assert.deepEqual(r.notes, ['name']);
    for (const bad of ['-v', '', 'a\nb', 'a b', 'a%b', '*', 'a'.repeat(254)]) assert.equal(sshAlias(bad), false, bad);
    const hostile = read('Host x\n  HostName -oProxyCommand=boom\n  User -l\n  ProxyJump "a b"\n');
    assert.deepEqual(hostile.hosts, [{ alias: 'x', address: 'x' }]);
    assert.deepEqual(hostile.notes, ['broken']);
  });

  it('nothing is run and no command or key line leaves the reader', () => {
    const marker = join(root, 'ran');
    const r = read(
      [
        `Match exec "touch ${marker}"`,
        '  User matched',
        '  Include config.d/*.conf',
        'Match all',
        '  User all',
        'Host a',
        `  ProxyCommand touch ${marker}`,
        `  LocalCommand touch ${marker}`,
        '  PermitLocalCommand yes',
        `  KnownHostsCommand /usr/bin/touch ${marker}`,
        '  IdentityFile ~/.ssh/id_invented',
      ].join('\n'),
    );
    assert.deepEqual(r, { state: 'ok', hosts: [{ alias: 'a', address: 'all@a' }], notes: ['match'] });
    assert.doesNotMatch(JSON.stringify(r), /touch|id_invented|matched/);
    assert.throws(() => execFileSync('ls', [marker], { stdio: 'pipe' }), 'the marker file was never made');
  });
});

describe('Include', () => {
  it('reads files inside the folder, by name, by ~ and by pattern, in order', () => {
    put('config.d/10-b', 'Host b\n');
    put('config.d/05-a', 'Host a\n');
    put('config.d/.hidden', 'Host hidden\n');
    put('work.conf', 'Host w\n');
    const r = read('Include config.d/* ~/.ssh/work.conf missing.conf\nHost last\n');
    assert.deepEqual(names(r), ['a', 'b', 'w', 'last']);
    assert.deepEqual(r.notes, []);
  });

  it('inside a Host block counts only for that host', () => {
    put('in.conf', 'User inner\nHost other\nHost a\n Port 7\n');
    const r = read('Host a\n Include in.conf\n HostName 192.0.2.3\nHost z\n');
    assert.deepEqual(r.hosts, [
      { alias: 'a', address: 'inner@192.0.2.3:7' },
      { alias: 'z', address: 'z' },
    ]);
  });

  it('never leaves the folder: a path, .., a link to a file or to a folder', () => {
    mkdirSync(join(root, 'out'));
    writeFileSync(join(root, 'out', 'x.conf'), 'Host outside\n');
    symlinkSync(join(root, 'out', 'x.conf'), join(ssh, 'link.conf'));
    symlinkSync(join(root, 'out'), join(ssh, 'dir.d'));
    const lines = [join(root, 'out/x.conf'), '../out/x.conf', 'link.conf', 'dir.d/x.conf', 'dir.d/*', '~/out/x.conf'];
    for (const p of [...lines, '~someone/x.conf', '${HOME}/x.conf', 'config.d/[ab].conf']) {
      const r = read(`Include "${p}"\nHost in\n`);
      assert.deepEqual([names(r), r.notes], [['in'], ['include']], p);
    }
  });

  it('never opens a file that may be a key, nor through a link', () => {
    // Not keys: text that would make a host if the reader opened one of these names.
    for (const f of ['id_invented', 'deploy', 'server.pem', 'config.d/git', 'config.d/id_x', 'config.d/box_ed25519'])
      put(f, 'Host leaked\n');
    put('config.d/git.pub', 'invented');
    symlinkSync(join(ssh, 'id_invented'), join(ssh, 'innocent.conf'));
    const r = read('Include * config.d/* innocent.conf deploy id_invented\nHost in\n');
    assert.deepEqual(names(r), ['in']);
    assert.deepEqual(r.notes, ['include', 'limit']);
  });

  it('never opens a file the config names as a key, whatever it is called, nor through a link', () => {
    put('config.d/plain', 'Host leaked\n');
    symlinkSync(join(ssh, 'config.d', 'plain'), join(ssh, 'innocent.conf'));
    const r = read('Include config.d/* innocent.conf\nHost in\n  IdentityFile "~/.ssh/config.d/plain"\n');
    assert.deepEqual([names(r), r.notes], [['in'], ['include']]);
  });

  it('stops at its limits: a loop, a tree of loops, a large file, a pipe', () => {
    put('loop.conf', 'Include loop.conf loop.conf\nHost l\n');
    const r = read('Include loop.conf\nHost in\n');
    assert.deepEqual(names(r), ['l', 'in']);
    assert.deepEqual(r.notes, ['limit']);
    put('big.conf', '#'.repeat(SSH_CONFIG_LIMITS.bytes + 1));
    assert.deepEqual(read('Include big.conf\nHost in\n'), {
      state: 'ok',
      hosts: [{ alias: 'in', address: 'in' }],
      notes: ['limit'],
    });
    if (process.platform !== 'win32') {
      execFileSync('mkfifo', [join(ssh, 'pipe.conf')]);
      assert.deepEqual(read('Include pipe.conf\nHost in\n').notes, ['include']);
    }
  });

  it('has one limit for the config and all it includes together', () => {
    const half = `Host half\n${'#'.repeat(SSH_CONFIG_LIMITS.bytes / 2)}\n`;
    for (const name of ['a.conf', 'b.conf', 'c.conf']) put(name, half.replace('half', name[0]!));
    const r = read('Include a.conf b.conf c.conf\nHost last\n');
    assert.deepEqual(
      r.hosts.map((h) => h.alias),
      ['a', 'last'],
      'the second does not fit any more',
    );
    assert.deepEqual(r.notes, ['limit']);
  });

  it('offers at most the limit of hosts', () => {
    const r = read(Array.from({ length: SSH_CONFIG_LIMITS.hosts + 1 }, (_, i) => `Host h${i}`).join('\n'));
    assert.equal(r.hosts.length, SSH_CONFIG_LIMITS.hosts);
    assert.deepEqual(r.notes, ['limit']);
  });
});

describe('a config that cannot be read', () => {
  it('missing, a folder or closed: a state, never a path or an error', () => {
    assert.deepEqual(read(), { state: 'missing', hosts: [], notes: [] });
    mkdirSync(join(ssh, 'config'));
    assert.deepEqual(read(), { state: 'unreadable', hosts: [], notes: [] });
    rmSync(join(ssh, 'config'), { recursive: true });
    put('config', 'Host a\n');
    chmodSync(join(ssh, 'config'), 0);
    if (process.platform !== 'win32' && process.getuid?.() !== 0)
      assert.deepEqual(read(), { state: 'unreadable', hosts: [], notes: [] });
  });
  it('a link to a key is not opened', () => {
    put('id_invented', 'Host leaked\n');
    symlinkSync(join(ssh, 'id_invented'), join(ssh, 'config'));
    assert.deepEqual(read(), { state: 'unreadable', hosts: [], notes: [] });
  });
});

describe('the reading in a thread of its own', () => {
  it('gives the same answer', async () => {
    const r = read('Host lab\n HostName 192.0.2.10\n');
    assert.deepEqual(await readSshConfigApart(join(ssh, 'config')), r);
  });

  it('a config made to be slow holds neither the service nor the owner', async () => {
    // Each of these names is held against each of the patterns.
    const many = Array.from({ length: 400 }, (_, i) => `${'a'.repeat(60)}${i}`).join(' ');
    const lines = Array.from({ length: 1500 }, (_, i) => `Host ${'*a'.repeat(30)}*b${i}\n Port 22`).join('\n');
    put('config', `Host ${many}\n${lines}\n`);
    let longest = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      last = now;
    }, 5);
    const started = performance.now();
    const answers = await Promise.all([1, 2].map(() => readSshConfigApart(join(ssh, 'config'), 300)));
    clearInterval(beat);
    assert.equal(answers[0], answers[1], 'one read for both');
    assert.deepEqual(answers[0], { state: 'unreadable', hosts: [], notes: ['limit'] });
    assert.ok(performance.now() - started < 3000);
    assert.ok(longest < 250, `the service stood still for ${Math.round(longest)} ms`);
  });
});
