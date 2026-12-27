import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TERMINAL_HOST_LABEL,
  askHostJob,
  bootoutHostJob,
  cleanOldHostCopies,
  ensureHostJob,
  hostPlistPath,
  hostSecretPath,
  hostSocketPath,
  prepareHostCopy,
  renderHostPlist,
  usesHostJob,
} from '../src/terminal-launchd.ts';

test('launchd part: default home gate, plist, versioned copy and finished job reload', async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-launchd-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const userHome = join(root, 'user');
  const defaultData = join(userHome, '.nerv');
  const customData = join(root, 'other-home');
  mkdirSync(defaultData, { recursive: true });
  mkdirSync(customData, { recursive: true });

  assert.equal(usesHostJob(defaultData, { platform: 'darwin', userHome }), true);
  assert.equal(usesHostJob(customData, { platform: 'darwin', userHome }), false, 'other NERV_HOME stays on pipe');
  assert.equal(usesHostJob(defaultData, { platform: 'linux', userHome }), false, 'Linux stays on pipe');

  // Fake source tree with the three host files and a fake node-pty package.
  const srcRoot = join(root, 'install');
  mkdirSync(join(srcRoot, 'src'), { recursive: true });
  mkdirSync(join(srcRoot, 'node_modules/node-pty/prebuilds/darwin-arm64'), { recursive: true });
  for (const name of ['terminal-channel.ts', 'terminal-pty.ts', 'terminal-host-server.ts'])
    writeFileSync(join(srcRoot, 'src', name), `// ${name} v1\n`);
  writeFileSync(join(srcRoot, 'node_modules/node-pty/package.json'), '{"name":"node-pty","version":"1.1.0"}\n');
  writeFileSync(join(srcRoot, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper'), 'bin', { mode: 0o755 });

  const copy1 = prepareHostCopy(defaultData, srcRoot);
  assert.ok(existsSync(copy1.entry));
  assert.equal(JSON.parse(readFileSync(join(copy1.folder, 'package.json'), 'utf8')).type, 'module');
  assert.ok(existsSync(join(copy1.folder, 'node_modules/node-pty/prebuilds/darwin-arm64/spawn-helper')));
  assert.equal(
    readdirSync(join(defaultData, 'terminals')).some((n) => n.includes('.tmp-')),
    false,
    'no temporary copy left behind',
  );
  // Same content reuses the same version folder.
  assert.equal(prepareHostCopy(defaultData, srcRoot).version, copy1.version);

  // Changed content gets a new version hash; cleanOldHostCopies drops the old one.
  writeFileSync(join(srcRoot, 'src/terminal-host-server.ts'), '// terminal-host-server.ts v2\n');
  const copy2 = prepareHostCopy(defaultData, srcRoot);
  assert.notEqual(copy2.version, copy1.version);
  cleanOldHostCopies(defaultData, copy2.folder);
  assert.equal(existsSync(copy1.folder), false);
  assert.equal(existsSync(copy2.folder), true);

  const plist = renderHostPlist({
    label: TERMINAL_HOST_LABEL,
    node: '/usr/local/bin/node',
    entry: copy2.entry,
    workingDir: copy2.folder,
    socketPath: hostSocketPath(defaultData),
    secretPath: hostSecretPath(defaultData),
    userHome,
    pathEnv: '/usr/bin:/bin',
  });
  assert.match(plist, /<string>com\.voidbrain\.nerv-terminals<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.doesNotMatch(plist, /KeepAlive/);
  assert.match(plist, /<key>Umask<\/key><integer>63<\/integer>/);

  // (1) Running job -> joins, never calls bootout or bootstrap.
  const calls: string[][] = [];
  const runningState = await askHostJob(
    async (_p, args) => {
      calls.push(args);
      return { status: 0, out: `\tpath = ${hostPlistPath(defaultData)}\n\tpid = 4242\n` };
    },
    501,
    TERMINAL_HOST_LABEL,
  );
  assert.equal(runningState.loaded, true);
  assert.equal(runningState.pid, 4242);

  calls.length = 0;
  const joined = await ensureHostJob({
    home: defaultData,
    sourceRoot: srcRoot,
    uid: 501,
    userHome,
    run: async (_p, args) => {
      calls.push(args);
      return { status: 0, out: `\tpath = ${hostPlistPath(defaultData)}\n\tpid = 4242\n` };
    },
  });
  assert.equal(joined.started, false);
  assert.deepEqual(calls, [['print', 'gui/501/com.voidbrain.nerv-terminals']], 'never bootouts a running job');

  // (2) Finished job still loaded (no pid) -> bootout, wait until gone, then bootstrap.
  calls.length = 0;
  let loaded = true;
  const restarted = await ensureHostJob({
    home: defaultData,
    sourceRoot: srcRoot,
    uid: 501,
    userHome,
    pause: async () => {},
    run: async (_p, args) => {
      calls.push(args);
      if (args[0] === 'print') {
        return loaded
          ? { status: 0, out: `\tpath = ${hostPlistPath(defaultData)}\n\tstate = not running\n` }
          : { status: 113, out: '' };
      }
      if (args[0] === 'bootout') {
        loaded = false;
        return { status: 0, out: '' };
      }
      if (args[0] === 'bootstrap') {
        loaded = true;
        return { status: 0, out: '' };
      }
      return { status: 1, out: '' };
    },
  });
  assert.equal(restarted.started, true);
  assert.equal(calls[0]![0], 'print');
  assert.equal(calls[1]![0], 'bootout');
  assert.ok(calls.some((c) => c[0] === 'bootstrap'));
  assert.ok(existsSync(hostPlistPath(defaultData)));

  const unloaded = await bootoutHostJob(
    async (_p, args) => {
      if (args[0] === 'bootout') loaded = false;
      if (args[0] === 'print') return loaded ? { status: 0, out: '\tpath = x\n' } : { status: 113, out: '' };
      return { status: 0, out: '' };
    },
    501,
    TERMINAL_HOST_LABEL,
    async () => {},
  );
  assert.equal(unloaded, true);
});
