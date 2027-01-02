// F-265-T03: registered apps and their state, by docs/decisions/app-contract.md. launchd, lsof and git are fakes here:
// no test loads, starts or stops a service. The stand-in app is test/fixtures/stand-in-app.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { installStandIn, standInAgent, standInNode } from './fixtures/stand-in-app/install.ts';
import { parseAgentFile } from '../src/apps-plist.ts';
import { APPS_FILE, inspectApp, readApps, writeApps, type AppsPlace } from '../src/apps.ts';
import { appRows, readHealth, stateOf, type AppFacts, type AppWork, type Probes } from '../src/apps-state.ts';
import { runApps, type AppsTerminal } from '../src/apps-cli.ts';
import { appsApi } from '../src/apps-api.ts';
import { AppRunner } from '../src/apps-launchd.ts';
import { makeServer } from '../src/server.ts';
import type { AppRow } from '../src/app-row.ts';
import { Store } from '../src/store.ts';

// The rules on owners, modes and launchd files are a Mac's; Windows has neither.
const posix = { skip: process.platform === 'win32' ? 'POSIX file owners and modes' : false };
const PID = 777;
const COMMIT = '0123456789abcdef0123456789abcdef01234567';
const NEWER = '89abcdef0123456789abcdef0123456789abcdef';

function place(t: TestContext): AppsPlace {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-apps-')));
  chmodSync(userHome, 0o755);
  t.after(() => rmSync(userHome, { recursive: true, force: true }));
  mkdirSync(join(userHome, '.nerv'), { mode: 0o700 });
  mkdirSync(join(userHome, 'daemons'));
  return {
    userHome,
    home: join(userHome, '.nerv'),
    installs: [join(userHome, '.nerv-app')],
    uid: process.getuid?.() ?? 0,
    launchdFolders: [join(userHome, 'Library/LaunchAgents'), join(userHome, 'daemons')],
  };
}

interface Fake {
  loaded?: { path: string; pid?: number; args?: string[] } | undefined;
  launchctl?: number;
  listeners?: { pid: number; command: string; address: string }[];
  answers?: boolean;
  health?: unknown;
  newest?: string;
  ancestor?: number;
  calls?: string[][];
}
/** launchctl print, lsof and git answer from `fake`; anything else fails the test. */
function probes(p: AppsPlace, fake: Fake): Probes {
  return {
    now: () => Date.parse('2026-12-22T15:00:00Z'),
    connects: async () => fake.answers ?? Boolean(fake.listeners?.length),
    health: async () => (fake.health === undefined ? null : (fake.health as never)),
    run: async (program, args) => {
      fake.calls?.push([program, ...args]);
      if (program === '/bin/launchctl') {
        assert.equal(args[0], 'print', 'T03 only asks launchd');
        assert.equal(args[1], `gui/${p.uid}/com.voidbrain.standin`);
        if (fake.launchctl) return { status: fake.launchctl, out: '' };
        const l = fake.loaded;
        if (!l) return { status: 113, out: '' };
        const argv = l.args ?? [standInNode(p.userHome), join(p.userHome, '.standin/app/server.mjs')];
        return {
          status: 0,
          out: `${args[1]} = {\n\tpath = ${l.path}\n\tstate = x\n\targuments = {\n${argv.map((a) => `\t\t${a}`).join('\n')}\n\t}\n${l.pid ? `\tpid = ${l.pid}\n` : ''}}\n`,
        };
      }
      if (program === '/usr/sbin/lsof')
        return {
          status: fake.listeners?.length ? 0 : 1,
          out: (fake.listeners ?? []).map((l) => `p${l.pid}\nc${l.command}\nf9\nn${l.address}\n`).join(''),
        };
      assert.equal(program, '/usr/bin/git');
      if (args.includes('rev-parse')) return { status: fake.newest ? 0 : 128, out: `${fake.newest ?? ''}\n` };
      if (args.includes('merge-base')) return { status: fake.ancestor ?? 0, out: '' };
      return { status: 0, out: 'refs/remotes/origin/main@{1798031100}\n' };
    },
  };
}
const ours = { pid: PID, command: 'node', address: '127.0.0.1:4390' };
const healthy = { app: 'standin', version: '1.2.0', lastUse: '2026-12-22T14:00:00.000Z', busy: false };

function terminal(p: AppsPlace, answer: string, fake: Fake = {}, more: Partial<AppsTerminal> = {}) {
  const printed: string[] = [];
  const asked: string[] = [];
  const io: AppsTerminal = {
    interactive: true,
    platform: 'darwin',
    print: (line) => void printed.push(line),
    ask: async (q) => {
      asked.push(q);
      return answer;
    },
    place: p,
    nervPorts: () => [4317, 4319],
    probes: probes(p, fake),
    ...more,
  };
  return { io, printed, asked, text: () => printed.join('\n') };
}
const add = async (p: AppsPlace) => runApps(['add', 'standin'], terminal(p, 'standin').io);
const row = async (p: AppsPlace, fake: Fake, work?: AppWork): Promise<AppRow> =>
  (await appRows(p, probes(p, fake), 'darwin', () => work)).apps[0]!;

test('F-265-T03: the launchd file reader takes plain XML and refuses what it does not know', () => {
  const read = parseAgentFile(standInAgent('/Users/tester'));
  assert.equal(read.Label, 'com.voidbrain.standin');
  assert.equal(read.RunAtLoad, true);
  assert.deepEqual(read.EnvironmentVariables, { STANDIN_PORT: '4390' });
  const wrap = (body: string) => `<plist version="1.0"><dict>${body}</dict></plist>`;
  assert.equal(parseAgentFile(wrap('<key>A</key><string>a &amp; b</string>')).A, 'a & b');
  for (const [body, why] of [
    ['<key>A</key><true/><key>A</key><false/>', /twice/],
    ['<key>A</key><string>&#47;x</string>', /&/],
    ['<key>A</key><string>a\nb</string>', /control/],
    ['<!-- x --><key>A</key><true/>', /Unexpected/],
    ['<key>A</key><data>AAAA</data>', /Unexpected/],
    ['<key>A</key>', /Unexpected/],
  ] as const)
    assert.throws(() => parseAgentFile(wrap(body)), why, body);
  assert.throws(() => parseAgentFile('bplist00'), /Unexpected/);
  assert.throws(() => parseAgentFile(wrap('') + 'x'), /Unexpected/);
});

test('F-265-T03: add shows what will run and registers only after the typed id', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const no = terminal(p, 'yes');
  await runApps(['add', 'standin'], no.io);
  assert.match(no.text(), /Nothing was registered/);
  assert.ok(!existsSync(join(p.home, APPS_FILE)));

  const yes = terminal(p, 'standin');
  await runApps(['add', 'standin'], yes.io);
  assert.match(yes.text(), /server\.mjs/);
  assert.match(yes.text(), /http:\/\/127\.0\.0\.1:4390/);
  assert.match(yes.text(), /30 minutes/);
  assert.match(yes.text(), /STANDIN_PORT/);
  assert.equal(yes.asked.length, 1);
  assert.equal(statSync(join(p.home, APPS_FILE)).mode & 0o777, 0o600);
  const entry = readApps(p.home).get('standin');
  assert.ok(entry?.kind === 'mac');
  assert.equal(entry.current, 'app');
  assert.match(entry.fingerprint, /^[0-9a-f]{64}$/);
});

test('F-265-T03: the values of variables are never printed', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome, {
    keys: { EnvironmentVariables: '<dict><key>STANDIN_KEY</key><string>invented-value</string></dict>' },
  });
  const io = terminal(p, 'standin');
  await runApps(['add', 'standin'], io.io);
  assert.match(io.text(), /STANDIN_KEY/);
  assert.ok(!io.text().includes('invented-value'));
  assert.ok(!readFileSync(join(p.home, APPS_FILE), 'utf8').includes('invented-value'));
});

test('F-265-T03: add refuses without a terminal, and an app needs a Mac', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  await assert.rejects(runApps(['add', 'standin'], terminal(p, 'standin', {}, { interactive: false }).io), /terminal/);
  await assert.rejects(
    runApps(['add-site', 'maps', '--name', 'Maps', '--url', 'https://example.org/'], {
      ...terminal(p, 'maps').io,
      interactive: false,
    }),
    /terminal/,
  );
  await assert.rejects(runApps(['add', 'standin'], terminal(p, 'standin', {}, { platform: 'linux' }).io), /need a Mac/);
  assert.ok(!existsSync(join(p.home, APPS_FILE)));
});

test('F-265-T03: a file changed while the question waits is not registered', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const io = terminal(
    p,
    'standin',
    {},
    {
      ask: async () => {
        installStandIn(p.userHome, { app: { name: 'Another' } });
        return 'standin';
      },
    },
  );
  await assert.rejects(runApps(['add', 'standin'], io.io), /changed while/);
  assert.ok(!existsSync(join(p.home, APPS_FILE)));
});

test('F-265-T03: a version that changed while the question waits is not registered', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const ask = async () => {
    installStandIn(p.userHome, { app: { version: '9.9.9' } });
    return 'standin';
  };
  await assert.rejects(runApps(['add', 'standin'], terminal(p, '', {}, { ask }).io), /changed while/);
});

test('F-265-T03: each registration and removal is one line in the service log', posix, async (t) => {
  const p = place(t);
  const log = join(p.home, 'service.log');
  installStandIn(p.userHome);
  await runApps(['add', 'standin'], terminal(p, 'no').io);
  assert.ok(!existsSync(log), 'a no writes nothing');
  await add(p);
  await runApps(['add-site', 'maps', '--name', 'Maps', '--url', 'https://example.org/a?key=x'], terminal(p, 'maps').io);
  await runApps(['remove', 'standin'], terminal(p, '').io);
  const lines = readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(lines.length, 3);
  assert.match(lines[0]!, /^apps: standin registered in a terminal, .*app, version 1\.2\.0, .*2026-12-22T15:00:00/);
  assert.match(
    lines[1]!,
    /^apps: maps registered in a terminal, https:\/\/example\.org, 2026/,
    'the address can hold a key',
  );
  assert.match(lines[2]!, /^apps: standin removed in a terminal/);
  assert.equal(statSync(log).mode & 0o777, 0o600);
});

test('F-265-T03: a log that cannot be written does not hide the registration', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  mkdirSync(join(p.home, 'service.log'));
  const io = terminal(p, 'standin');
  await runApps(['add', 'standin'], io.io);
  assert.equal(readApps(p.home).size, 1);
  assert.match(io.text(), /standin is registered, but not logged/);
  const gone = terminal(p, '');
  await runApps(['remove', 'standin'], gone.io);
  assert.match(gone.text(), /no longer registered, but not logged/);
});

test('F-265-T03: a Node link moved while the question waits is not registered', posix, async (t) => {
  const p = place(t);
  mkdirSync(join(p.userHome, 'other'));
  writeFileSync(join(p.userHome, 'other/node'), '', { mode: 0o755 });
  const link = join(p.userHome, 'node');
  symlinkSync(standInNode(p.userHome), link);
  const program = join(p.userHome, '.standin/app/server.mjs');
  installStandIn(p.userHome, {
    keys: { ProgramArguments: `<array><string>${link}</string><string>${program}</string></array>` },
  });
  const ask = async () => {
    rmSync(link);
    symlinkSync(join(p.userHome, 'other/node'), link);
    return 'standin';
  };
  await assert.rejects(runApps(['add', 'standin'], terminal(p, '', {}, { ask }).io), /changed while/);
});

test('F-265-T03: each rule on the launchd file refuses', posix, async (t) => {
  const p = place(t);
  const s = (v: string) => `<string>${v}</string>`;
  const base = join(p.userHome, '.standin');
  const node = s(standInNode(p.userHome));
  const file = s(join(base, 'app/server.mjs'));
  mkdirSync(join(p.userHome, 'elsewhere'));
  writeFileSync(join(p.userHome, 'elsewhere/server.mjs'), '');
  for (const [name, keys, why] of [
    ['label', { Label: s('com.voidbrain.other') }, /Label/],
    ['unknown key', { WatchPaths: `<array>${s('/x')}</array>` }, /WatchPaths/],
    ['shell', { ProgramArguments: `<array>${s('/bin/sh')}${file}</array>` }, /Node/],
    ['relative node', { ProgramArguments: `<array>${s('node')}${file}</array>` }, /Node/],
    ['node flag', { ProgramArguments: `<array>${node}${s('--import=x')}${file}</array>` }, /ProgramArguments/],
    ['more arguments', { ProgramArguments: `<array>${node}${file}${s('x')}</array>` }, /ProgramArguments/],
    [
      'program elsewhere',
      { ProgramArguments: `<array>${node}${s(join(p.userHome, 'elsewhere/server.mjs'))}</array>` },
      /version folder/,
    ],
    [
      'program through ..',
      { ProgramArguments: `<array>${node}${s(join(base, 'app') + '/../../elsewhere/server.mjs')}</array>` },
      /version folder/,
    ],
    [
      'short version folder',
      { ProgramArguments: `<array>${node}${s(join(base, 'versions/0123456/server.mjs'))}</array>` },
      /version folder/,
    ],
    ['works elsewhere', { WorkingDirectory: s(p.userHome) }, /WorkingDirectory/],
    ['logs to a profile', { StandardOutPath: s(join(p.userHome, '.zprofile')) }, /StandardOutPath/],
    ['logs deeper', { StandardErrorPath: s(join(base, 'logs/../app/server.mjs')) }, /StandardErrorPath/],
    ['variable', { EnvironmentVariables: `<dict><key>NODE_OPTIONS</key>${s('--x')}</dict>` }, /NODE_OPTIONS/],
    ['not at load', { RunAtLoad: '<false/>' }, /RunAtLoad/],
    ['kept alive on demand', { KeepAlive: '<true/>' }, /KeepAlive/],
    ['conditional keep alive', { KeepAlive: '<dict><key>Crashed</key><true/></dict>' }, /KeepAlive/],
    ['open umask', { Umask: '<integer>0</integer>' }, /Umask/],
    ['group umask', { Umask: '<integer>2</integer>' }, /Umask/],
    ['true umask', { Umask: '<true/>' }, /Umask/],
    ['umask as text', { Umask: s('022') }, /Umask/],
    ['process type list', { ProcessType: `<array>${s('Background')}</array>` }, /ProcessType/],
    ['unknown process type', { ProcessType: s('Fast') }, /ProcessType/],
    ['throttle as text', { ThrottleInterval: s('5') }, /ThrottleInterval/],
    ['long exit', { ExitTimeOut: '<integer>60</integer>' }, /ExitTimeOut/],
  ] as const) {
    installStandIn(p.userHome, { keys: keys as Record<string, string> });
    await assert.rejects(add(p), why, name);
  }
  assert.ok(!existsSync(join(p.home, APPS_FILE)));
});

test('F-265-T03: a link or a file others can write is refused', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const base = join(p.userHome, '.standin');
  chmodSync(join(base, 'app/server.mjs'), 0o666);
  await assert.rejects(add(p), /others can write/);
  chmodSync(join(base, 'app/server.mjs'), 0o644);
  chmodSync(join(base, 'app'), 0o777);
  await assert.rejects(add(p), /others can write/);
  chmodSync(join(base, 'app'), 0o755);
  renameSync(join(base, 'app'), join(p.userHome, 'real-app'));
  symlinkSync(join(p.userHome, 'real-app'), join(base, 'app'));
  await assert.rejects(add(p), /is a link/);
});

test('F-265-T03: Node may be named by a package manager’s link', posix, async (t) => {
  const p = place(t);
  mkdirSync(join(p.userHome, 'opt/bin'), { recursive: true });
  const link = join(p.userHome, 'opt/bin/node');
  symlinkSync(standInNode(p.userHome), link);
  const program = join(p.userHome, '.standin/app/server.mjs');
  installStandIn(p.userHome, {
    keys: { ProgramArguments: `<array><string>${link}</string><string>${program}</string></array>` },
  });
  const io = terminal(p, 'standin');
  await runApps(['add', 'standin'], io.io);
  assert.ok(io.text().includes(realpathSync(standInNode(p.userHome))), 'what the link leads to is shown');
  assert.equal(readApps(p.home).size, 1);
  rmSync(link);
  symlinkSync('/bin/sh', link);
  await assert.rejects(add(p), /leads to .*sh/, 'a link named node to a shell');
});

test('F-265-T03: app.json is refused with the field named', posix, async (t) => {
  const p = place(t);
  for (const [app, why] of [
    [{ contract: 2 }, /contract/],
    [{ id: 'other' }, /id/],
    [{ extra: 1 }, /extra/],
    [{ name: 'a\u001b[2Jb' }, /name/],
    [{ what: { en: 'Only English' } }, /what/],
    [{ address: 'http://localhost:4390' }, /address/],
    [{ address: 'http://127.0.0.1:4390/' }, /address/],
    [{ address: 'http://192.0.2.1:4390' }, /address/],
    [{ data: 'maybe' }, /data/],
    [{ build: '../build.mjs' }, /build/],
    [{ build: 'missing.mjs' }, /missing\.mjs/],
    [{ source: { checkout: 'relative', commit: COMMIT } }, /source/],
    [{ source: { checkout: '/invented', commit: 'main' } }, /source/],
  ] as const) {
    installStandIn(p.userHome, { app });
    await assert.rejects(add(p), why, JSON.stringify(app));
  }
  installStandIn(p.userHome, { folder: `versions/${NEWER}` });
  await assert.rejects(add(p), /source\.commit/, 'a version folder is named after its commit');
});

test('F-265-T03: ids and ports that belong to others are refused', posix, async (t) => {
  const p = place(t);
  for (const id of ['nerv', 'node', 'dyld', 'ssh', 'fpvbuddy-mcp', 'a', '../x', 'Clay'])
    await assert.rejects(runApps(['add', id], terminal(p, id).io), /id/, id);
  for (const port of [4310, 4317, 4320, 8787, 4200, 80, 5123]) {
    installStandIn(p.userHome, { app: { address: `http://127.0.0.1:${port}` } });
    await assert.rejects(
      runApps(['add', 'standin'], terminal(p, 'standin', {}, { nervPorts: () => [5123] }).io),
      /port/i,
      String(port),
    );
  }
  installStandIn(p.userHome);
  await assert.rejects(
    runApps(['add', 'standin'], terminal(p, 'standin', { loaded: { path: '/elsewhere/a.plist' } }).io),
    /loaded/,
  );
  p.home = join(p.userHome, '.standin/nerv');
  mkdirSync(p.home);
  await assert.rejects(add(p), /NERV/);
});

test('F-265-T03: another launchd file with its label or folder refuses the id', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const other = join(p.userHome, 'daemons/other.plist');
  for (const text of [
    '<string>com.voidbrain.standin</string>',
    `<string>${p.userHome}/.standin/app/x.mjs</string>`,
    '<string>cd ~/.standin</string>',
    '<string>~/.Standin/app/x.mjs</string>',
    '<string>COM.voidbrain.standin</string>',
    '<string>.standin/app/x.mjs</string>',
    '<string>/x/&#46;standin/app</string>',
    '<string>/x/&#x2E;standin/app</string>',
    '<string>/x/&#x0000002e;standin/app</string>',
    '<string>/x/&#0000046;standin/app</string>',
    '<string>com.voidbrain.&#115;tandin</string>',
    '<string>com.voidbrain.<!-- x -->standin</string>',
    '<string>com.voidbrain.<![CDATA[standin]]></string>',
    'bplist00_\u0015com.voidbrain.standin_',
  ]) {
    writeFileSync(other, text);
    await assert.rejects(add(p), /other\.plist/, text);
  }
  writeFileSync(
    other,
    '<string>com.voidbrain.standin-tools</string><string>/x/.standin-tools/a</string><string>org.standin.x</string>',
  );
  await add(p);
  // Words of its own could spell anything: NERV does not guess, the owner is told.
  writeFileSync(other, '<!DOCTYPE plist [<!ENTITY a "standin">]><string>com.voidbrain.&a;</string>');
  const told = terminal(p, 'standin');
  await runApps(['add', 'standin'], told.io);
  assert.match(told.text(), /Not checked.*other\.plist/);
  // Both of the places the contract names, at once.
  writeFileSync(join(p.userHome, 'Library/LaunchAgents/com.voidbrain.standin.plist'), standInAgent(p.userHome));
  await assert.rejects(add(p), /two launchd files/);
});

test('F-265-T03: comment and CDATA marks in another launchd file hide nothing', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const other = join(p.userHome, 'daemons/other.plist');
  const label = '<string>com.voidbrain.standin</string>';
  for (const text of [
    `<string><![CDATA[<!--]]></string>${label}<!-- x -->`,
    `<!-- <![CDATA[ -->${label}<!-- ]]> -->`,
    `<!-- a <!-- b -->${label}`,
    `<!-<!-- x -->- ${label} -->`,
    '<string>com.voidbrain.<!-- a --><!-- b -->standin</string>',
    `<!-- never closed ${label}`,
    `<![CDATA[ never closed ${label}`,
  ]) {
    writeFileSync(other, text);
    await assert.rejects(add(p), /other\.plist/, text);
  }
  // Marks that are not XML: nobody can say what launchd makes of them, so the owner is told.
  for (const text of ['<string>x</string><!-- never closed', '<![CDATA[ never closed', '<string>a <! b</string>']) {
    writeFileSync(other, text);
    const told = terminal(p, 'standin');
    await runApps(['add', 'standin'], told.io);
    assert.match(told.text(), /Not checked.*other\.plist/, text);
  }
  writeFileSync(other, '<!DOCTYPE plist PUBLIC "x" "y"><!-- com.voidbrain.standin --><string>org.other</string>');
  const fine = terminal(p, 'standin');
  await runApps(['add', 'standin'], fine.io);
  assert.doesNotMatch(fine.text(), /Not checked/, 'a comment names nothing that runs');
});

test('F-265-T13: a comment mark that is no comment is found or told', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const other = join(p.userHome, 'daemons/other.plist');
  const label = '<string>com.voidbrain.standin</string>';
  const began = performance.now();
  for (const text of [
    `<?a <!-- ?>${label}<string>--></string>`,
    `<!DOCTYPE plist PUBLIC "<!--" "y">${label}<string>--></string>`,
    `<!DOCTYPE plist PUBLIC ">" "<!--">${label}<string>--></string>`,
    `<string a="<!--">x</string>${label}<string a="-->">x</string>`,
    `<string a='> <!--'>x</string>${label}<string>--></string>`,
    '<key>a</key><?xml version="1.0"?><string>x</string>',
    `<!-->${label}<string>--></string>`,
    '<?xml version="1.0" encoding="utf-7"?><string>com.voidbrain+AC4-standin</string>',
    "<?xml version='1.0' encoding = 'UTF-16'?><string>x</string>",
    // Without its zero bytes, U+213C U+2D2D reads as <!--.
    Buffer.from(`\ufeff<string>\u213c\u2d2d</string>${label}<string>--></string>`, 'utf16le'),
    '<!--'.repeat(50_000),
    // The older form of a plist, with an octal code.
    '{ Label = "com.voidbrain.\\163tandin"; }',
  ]) {
    writeFileSync(other, text);
    const told = terminal(p, 'standin');
    await runApps(['add', 'standin'], told.io).then(
      () => assert.match(told.text(), /Not checked.*other\.plist/, String(text).slice(0, 90)),
      (e: Error) => assert.match(e.message, /other\.plist/, String(text).slice(0, 90)),
    );
  }
  assert.ok(performance.now() - began < 20_000, 'a file of open comments is read once, not once per mark');
  // What ordinary files hold is no reason to ask the owner.
  writeFileSync(
    other,
    `<?xml version='1.0' encoding='utf-8'?>\n<!DOCTYPE plist SYSTEM "file://localhost/System/Library/DTDs/PropertyList.dtd">\n<plist version="1.0"><dict><!-- <a> & "b" --><key>A</key><true /><key>B</key><string>x > "y"</string></dict></plist>`,
  );
  const fine = terminal(p, 'standin');
  await runApps(['add', 'standin'], fine.io);
  assert.doesNotMatch(fine.text(), /Not checked/);
  // One of Apple's own files has no quotes at all.
  writeFileSync(
    other,
    '<?xml version=1.0 encoding=UTF-8?>\n<!DOCTYPE plist PUBLIC -//Apple//DTD PLIST 1.0//EN http://www.apple.com/DTDs/PropertyList-1.0.dtd>\n<plist version=1.0><dict></dict></plist>',
  );
  const bare = terminal(p, 'standin');
  await runApps(['add', 'standin'], bare.io);
  assert.doesNotMatch(bare.text(), /Not checked/);
});

test("F-265-T03: a variable must begin with the id's own name", posix, async (t) => {
  const p = place(t);
  const variable = (name: string) =>
    installStandIn(p.userHome, {
      keys: { EnvironmentVariables: `<dict><key>${name}</key><string>x</string></dict>` },
    });
  for (const name of [
    'STANDIN_',
    'STANDIN',
    'STANDINS_A',
    'standin_A',
    'STANDIN_a',
    'STANDIN_A.B',
    'XSTANDIN_A',
    '.*_A',
  ]) {
    variable(name);
    await assert.rejects(add(p), /is not allowed/, name);
  }
  variable('STANDIN_A_2');
  await add(p);
});

test('F-265-T03: an always-on app lives in LaunchAgents', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome, { runs: 'always' });
  const io = terminal(p, 'standin');
  await runApps(['add', 'standin'], io.io);
  assert.match(io.text(), /every login/);
  // The same file kept as on demand is refused.
  installStandIn(p.userHome, { runs: 'always', app: { runs: 'on-demand' } });
  await assert.rejects(add(p), /on-demand/);
});

test('F-265-T03: a website needs https and is a link', async (t) => {
  const p = place(t);
  const site = (url: string) => runApps(['add-site', 'maps', '--name', 'Maps', '--url', url], terminal(p, 'maps').io);
  for (const url of ['http://example.org', 'javascript:alert(1)', 'https://user:key@example.org/', 'x'])
    await assert.rejects(site(url), /https/, url);
  await site('https://example.org/map');
  const { apps } = await appRows(p, probes(p, {}), 'linux');
  assert.deepEqual(
    apps.map((a) => [a.id, a.kind, a.state, a.buttons, a.address]),
    [['maps', 'site', 'online', ['open'], 'https://example.org/map']],
  );
  await assert.rejects(runApps(['add-site', 'maps', '--name', 'Maps'], terminal(p, 'maps').io), /Usage/);
});

test('F-265-T05: a website takes its icon and its line of text from the command', async (t) => {
  const p = place(t);
  const base = ['add-site', 'maps', '--name', 'Maps', '--url', 'https://example.org/'];
  const site = (...more: string[]) => runApps([...base, ...more], terminal(p, 'maps').io);
  for (const more of [['--en', 'Invented maps'], ['--icon'], ['--icon', '🧪', '--icon', '🧪'], ['--colour', 'red']])
    await assert.rejects(site(...more), /Usage/, more.join(' '));
  await assert.rejects(site('--icon', 'far too long for an icon'), /icon/);
  await assert.rejects(site('--en', 'x'.repeat(121), '--it', 'x'), /120/);
  await site('--icon', '🧪', '--en', 'Invented maps', '--it', 'Mappe inventate');
  const { apps } = await appRows(p, probes(p, {}), 'linux');
  assert.deepEqual([apps[0]!.icon, apps[0]!.what], ['🧪', { en: 'Invented maps', it: 'Mappe inventate' }]);
});

test('F-265-T03: list and remove', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  await add(p);
  const list = terminal(p, '');
  await runApps(['list'], list.io);
  assert.match(list.text(), /Stand-in \(standin\) · off/);
  await runApps(['remove', 'standin'], terminal(p, '').io);
  assert.equal(readApps(p.home).size, 0);
  assert.ok(existsSync(join(p.userHome, '.standin/app/server.mjs')), 'the app itself stays');
  await assert.rejects(runApps(['remove', 'standin'], terminal(p, '').io), /No app standin/);
  await assert.rejects(runApps(['start', 'standin'], terminal(p, '').io), /Usage/);
});

test('F-265-T03: an apps.json that cannot be read says so and is not replaced', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  await add(p);
  const good = JSON.parse(readFileSync(join(p.home, APPS_FILE), 'utf8')) as { apps: Record<string, unknown>[] };
  for (const text of [
    '{',
    '{"version":2,"apps":[]}',
    JSON.stringify({ ...good, apps: [{ ...good.apps[0], current: '../../x' }] }),
    JSON.stringify({ ...good, apps: [{ ...good.apps[0], extra: 1 }] }),
  ]) {
    writeFileSync(join(p.home, APPS_FILE), text);
    assert.throws(() => readApps(p.home), /apps\.json/);
    await assert.rejects(add(p), /apps\.json/);
    assert.equal(readFileSync(join(p.home, APPS_FILE), 'utf8'), text);
  }
});

test('F-265-T03: the first row of the table that fits is the state', () => {
  const agent = '/h/.standin/agent.plist';
  const args = ['/n/node', '/h/.standin/app/server.mjs'];
  const base: AppFacts = {
    agent,
    args,
    port: 4390,
    always: false,
    installed: true,
    loaded: null,
    listeners: [],
    answers: false,
    health: null,
    justStarted: false,
    updatable: true,
  };
  const loaded = { path: agent, pid: PID, args };
  const good = { loaded, listeners: [ours], answers: true, health: healthy };
  const other = { pid: 5, command: 'python', address: '127.0.0.1:4390' };
  for (const [name, facts, state, buttons] of [
    ['off', {}, 'off', ['open', 'update']],
    ['off, nothing newer', { updatable: false }, 'off', ['open']],
    ['running', good, 'running', ['open', 'stop', 'update']],
    ['updating before all', { ...good, updating: true, changed: 'x' }, 'updating', []],
    ['unfinished', { phase: 'switch' }, 'unfinished', ['back']],
    ['killed in try, new version runs', { ...good, phase: 'try' }, 'running', ['open', 'stop', 'update']],
    ['back failed, app still runs', { ...good, phase: 'back' }, 'unfinished', ['back']],
    ['not installed', { installed: false, loaded }, 'not-installed', []],
    ['changed', { changed: 'x' }, 'changed', ['register']],
    ['changed and loaded', { ...good, changed: 'x' }, 'changed', ['register', 'stop']],
    ['a copy elsewhere', { listeners: [ours], answers: true, health: healthy }, 'port-used', []],
    ['another program too', { ...good, listeners: [ours, other] }, 'port-used', ['stop']],
    ['another user', { answers: true }, 'port-used', []],
    ['loaded from another file', { ...good, loaded: { ...loaded, path: '/x.plist' } }, 'not-answering', ['stop']],
    ['runs another version', { ...good, loaded: { ...loaded, args: ['/n/node', '/x'] } }, 'not-answering', ['stop']],
    ['on every address', { ...good, listeners: [{ ...ours, address: '*:4390' }] }, 'not-answering', ['stop']],
    ['on two addresses', { ...good, listeners: [ours, { ...ours, address: '[::1]:4390' }] }, 'not-answering', ['stop']],
    ['no health', { ...good, health: null }, 'not-answering', ['stop']],
    ['starting', { loaded, justStarted: true }, 'starting', ['stop']],
    ['always, restarting', { always: true, loaded: { path: agent, args } }, 'not-answering', ['stop']],
    ['on demand, ended', { loaded: { path: agent, args } }, 'off', ['open', 'update']],
  ] as const) {
    assert.deepEqual(stateOf({ ...base, ...(facts as Partial<AppFacts>) }), { state, buttons }, name);
  }
});

test('F-265-T03: the row is read from launchd, the port and the app', posix, async (t) => {
  const p = place(t);
  const agent = installStandIn(p.userHome);
  await add(p);
  const off = await row(p, { newest: NEWER });
  assert.equal(off.state, 'off');
  assert.deepEqual(off.update, { installed: COMMIT, newest: NEWER, seenAt: new Date(1798031100_000).toISOString() });
  assert.deepEqual(off.buttons, ['open'], 'no build file: NERV shows the newer version and cannot build it');
  assert.equal(off.idleMinutes, 30);

  const running = await row(p, { loaded: { path: agent, pid: PID }, listeners: [ours], health: healthy });
  assert.equal(running.state, 'running');
  assert.equal(running.version, '1.2.0');
  assert.equal(running.busy, false);
  assert.equal(running.lastUse, healthy.lastUse);

  const elsewhere = await row(p, { listeners: [ours], health: healthy });
  assert.equal(elsewhere.state, 'port-used');
  assert.equal(elsewhere.usedBy, 'node');
  assert.equal((await row(p, { answers: true })).usedBy, null);
  const silent = await row(p, { launchctl: 1 });
  assert.equal(silent.state, 'not-answering');
  assert.deepEqual(silent.buttons, [], 'without launchd NERV proves nothing and offers nothing');
});

test('F-265-T03: the update mark is late, never early, and git only reads', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  await add(p);
  assert.equal((await row(p, { newest: COMMIT })).update, undefined);
  assert.equal((await row(p, { newest: NEWER, ancestor: 1 })).update, undefined);
  assert.equal((await row(p, {})).update, undefined);
  const calls: string[][] = [];
  await row(p, { newest: NEWER, calls });
  const git = calls.filter((c) => c[0] === '/usr/bin/git');
  assert.equal(git.length, 3);
  for (const c of git) {
    assert.ok(['rev-parse', 'merge-base', 'log'].some((w) => c.includes(w)));
    for (const off of ['core.hooksPath=/dev/null', 'core.fsmonitor=false', 'log.showSignature=false'])
      assert.ok(c.includes(off), off);
  }
});

test(
  'F-265-T03: a changed launchd file or app.json suspends the app until it is registered again',
  posix,
  async (t) => {
    const p = place(t);
    const agent = installStandIn(p.userHome);
    await add(p);
    const loaded = { path: agent, pid: PID };
    installStandIn(p.userHome, {
      app: { version: '1.3.0', source: { checkout: '/invented/stand-in', commit: NEWER } },
    });
    assert.equal((await row(p, {})).state, 'off', 'version and commit may change');
    installStandIn(p.userHome, { app: { name: 'Another' } });
    assert.deepEqual([(await row(p, {})).state, (await row(p, { loaded })).buttons], ['changed', ['register', 'stop']]);
    installStandIn(p.userHome, { keys: { Umask: '<integer>18</integer>' } });
    assert.equal((await row(p, {})).state, 'changed');
    installStandIn(p.userHome, { keys: { Label: '<string>com.voidbrain.x</string>' } });
    assert.match((await row(p, {})).why ?? '', /Label/);
    await rmSync(agent);
    assert.equal((await row(p, {})).state, 'not-installed');
    installStandIn(p.userHome);
    assert.equal((await row(p, {})).state, 'off');
    rmSync(join(p.userHome, '.standin/app/app.json'));
    assert.equal((await row(p, {})).state, 'not-installed');
  },
);

test('F-265-T03: another version folder is Changed, unless this update put it there', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  await add(p);
  const folder = `versions/${NEWER}`;
  const agent = installStandIn(p.userHome, {
    folder,
    app: { source: { checkout: '/invented/stand-in', commit: NEWER } },
  });
  assert.equal((await row(p, {})).state, 'changed');
  const back = { version: '1.2.0', since: '2026-12-22T14:05:00.000Z', folder: '/h/.standin/set-aside' };
  const args = [standInNode(p.userHome), join(p.userHome, '.standin', folder, 'server.mjs')];
  const good = { loaded: { path: agent, pid: PID, args }, listeners: [ours], health: healthy };
  assert.equal((await row(p, good, { unfinished: { phase: 'try', folder, back } })).state, 'running');
  const failed = await row(p, {}, { unfinished: { phase: 'try', folder, back } });
  assert.equal(failed.state, 'unfinished');
  assert.deepEqual(failed.back, back);
  // T07 records the switch: the pin holds, because only the folder moved.
  const apps = readApps(p.home);
  const entry = apps.get('standin')!;
  assert.ok(entry.kind === 'mac');
  apps.set('standin', { ...entry, current: folder, previous: 'app' });
  writeApps(p.home, apps);
  assert.equal((await row(p, good)).state, 'running');
});

test('F-265-T03: health is four fields, small, in time, from the right app, without a redirect', async (t) => {
  let answer: { status?: number; body: string; headers?: Record<string, string> } = { body: '' };
  const server = createServer((_req, res) => {
    res.writeHead(answer.status ?? 200, answer.headers).end(answer.body);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const ask = (body: unknown, more: Partial<typeof answer> = {}) => {
    answer = { body: typeof body === 'string' ? body : JSON.stringify(body), ...more };
    return readHealth(port, 'standin');
  };
  assert.deepEqual(await ask(healthy), healthy);
  for (const bad of [
    'x',
    'null',
    { ...healthy, app: 'clay' },
    { ...healthy, busy: 'no' },
    { ...healthy, lastUse: 'yesterday' },
    { ...healthy, extra: 1 },
    { ...healthy, version: 'v'.repeat(5000) },
  ])
    assert.equal(await ask(bad), null);
  assert.equal(await ask(healthy, { status: 302, headers: { Location: `http://127.0.0.1:${port}/` } }), null);
  assert.equal(await ask(healthy, { status: 500 }), null);
  server.close();
  server.closeAllConnections();
  assert.equal(await readHealth(port, 'standin'), null);
});

test('F-265-T03: the stand-in app answers its health and ends on SIGTERM', posix, async () => {
  const child = spawn(process.execPath, [join(import.meta.dirname, 'fixtures/stand-in-app/server.mjs')], {
    env: { STANDIN_PORT: '0' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    const [line] = (await once(child.stdout, 'data')) as [Buffer];
    const port = Number(String(line).trim());
    const health = await readHealth(port, 'standin');
    assert.equal(health?.version, '1.2.0');
    const page = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(page.headers.get('content-security-policy'), "frame-ancestors 'none'");
    const ping = async (origin?: string) => {
      const req = request({ port, host: '127.0.0.1', method: 'POST', path: '/used', agent: false });
      if (origin) req.setHeader('Origin', origin);
      req.end();
      const [res] = (await once(req, 'response')) as [IncomingMessage];
      res.resume();
      return (await readHealth(port, 'standin'))?.lastUse;
    };
    for (const origin of [
      'https://example.org',
      'http://127.0.0.1:4317',
      `http://localhost:${port}`,
      'null',
      undefined,
    ])
      assert.equal(await ping(origin), health?.lastUse, origin);
    assert.notEqual(await ping(`http://127.0.0.1:${port}`), health?.lastUse);
  } finally {
    const ended = once(child, 'exit');
    child.kill('SIGTERM');
    assert.deepEqual(await ended, [0, null]);
  }
});

test('F-265-T03: the list is the signed-in owner’s, and no request can add an app', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  await add(p);
  const token = 'a'.repeat(32);
  const store = new Store(':memory:');
  const server = makeServer(store, token, { apps: appsApi(new AppRunner(p, probes(p, {})), 'darwin') }).listen(
    0,
    '127.0.0.1',
  );
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.close();
  });
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/apps`;
  const headers = { Authorization: `Bearer ${token}` };
  assert.equal((await fetch(at)).status, 401);
  const answer = (await (await fetch(at, { headers })).json()) as { mac: boolean; apps: AppRow[] };
  assert.equal(answer.mac, true);
  assert.deepEqual(
    answer.apps.map((a) => [a.id, a.state]),
    [['standin', 'off']],
  );
  assert.equal((await fetch(at + '?x=1', { headers })).status, 400);
  assert.equal((await fetch(at + '/standin', { headers })).status, 404);
  for (const method of ['POST', 'PUT', 'DELETE'])
    assert.equal((await fetch(at, { method, headers, body: '{}' })).status, 405, method);
  writeFileSync(join(p.home, APPS_FILE), '{');
  const broken = await fetch(at, { headers });
  assert.equal(broken.status, 500);
  assert.match(((await broken.json()) as { error: string }).error, /apps\.json/);
});

test('F-265-T03: the nerv command lists, and refuses to register without a terminal', posix, async (t) => {
  const p = place(t);
  installStandIn(p.userHome);
  const nerv = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], {
      env: { PATH: process.env.PATH, HOME: p.userHome, NERV_HOME: p.home },
      input: 'standin\n',
      encoding: 'utf8',
    });
  const add = nerv('apps', 'add', 'standin');
  assert.equal(add.status, 1);
  assert.match(add.stderr, /in a terminal/);
  assert.ok(!existsSync(join(p.home, APPS_FILE)));
  const list = nerv('apps');
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /No apps registered/);
});

test('F-265-T03: inspect reads the folder the launchd file names', posix, (t) => {
  const p = place(t);
  installStandIn(p.userHome, {
    folder: `versions/${COMMIT}`,
  });
  assert.equal(inspectApp(p, 'standin').current, `versions/${COMMIT}`);
});

test(
  "F-265-T15: the owner's stand-in passes a registration, and its newer version is seen as an update",
  posix,
  async (t) => {
    const p = place(t);
    const hand = (what: string) =>
      spawnSync(process.execPath, [join(import.meta.dirname, 'fixtures/stand-in-app/by-hand.ts'), what], {
        env: { ...process.env, HOME: p.userHome },
        encoding: 'utf8',
      });
    const made = hand('install');
    assert.equal(made.status, 0, made.stderr);
    // Not this machine's Node: on CI others can write it, and a registration refuses that.
    const agent = join(p.userHome, '.standin/agent.plist');
    const own = standInNode(p.userHome);
    mkdirSync(join(p.userHome, 'bin'), { recursive: true, mode: 0o755 });
    writeFileSync(own, '', { mode: 0o755 });
    const text = readFileSync(agent, 'utf8');
    assert.ok(text.includes(`<string>${process.execPath}</string>`));
    writeFileSync(agent, text.replace(`<string>${process.execPath}</string>`, `<string>${own}</string>`));
    const { app, current } = inspectApp(p, 'standin');
    assert.deepEqual([app.version, app.build, current], ['1.2.0', 'build.mjs', 'app']);
    const git = (...args: string[]) =>
      spawnSync('git', ['-C', app.source.checkout, ...args], { encoding: 'utf8' }).stdout.trim();
    assert.equal(git('rev-parse', 'refs/remotes/origin/main'), app.source.commit);
    assert.equal(hand('newer').status, 0);
    assert.notEqual(git('rev-parse', 'refs/remotes/origin/main'), app.source.commit);
    assert.equal(git('rev-parse', 'refs/remotes/origin/main~1'), app.source.commit);
    assert.equal(inspectApp(p, 'standin').app.version, '1.2.0', 'the installed app stays as it is');
    assert.notEqual(hand('install').status, 0, 'never over one that is there');
  },
);
