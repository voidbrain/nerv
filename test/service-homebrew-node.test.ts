import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { renderService } from '../src/service.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const src = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);

/** A home, an install folder and a Homebrew prefix that are all fakes; the only programs on PATH are two stubs. */
function fixture(platform: 'darwin' | 'linux') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b539-')));
  const file = (path: string, text: string, mode = 0o600) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, { mode });
    return join(dir, path);
  };
  const cellar = file('brew/Cellar/node/1.0.0_1/bin/node', '#!/bin/sh\n', 0o755);
  mkdirSync(join(dir, 'brew/opt'));
  symlinkSync('../Cellar/node/1.0.0_1', join(dir, 'brew/opt/node'));
  for (const name of ['launchctl', 'systemctl']) file(`bin/${name}`, '#!/bin/sh\nexit 0\n', 0o755);
  for (const path of ['src/cli.ts', 'package.json', 'dist/web/browser/index.html']) file(`.nerv-app/${path}`, '{}\n');
  writeFileSync(join(dir, '.nerv-app/package.json'), '{"engines":{"node":">=24.0.0"}}\n');
  mkdirSync(join(dir, '.nerv'), { mode: 0o700 });
  file('.nerv/config.json', '{"base":{"id":"BASE-01","name":"Neutral"},"port":1}\n');
  const keys = generateKeyPairSync('ed25519');
  file('.nerv/base-key', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
  file('.nerv/base.pub', keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'), 0o644);
  const data = new DatabaseSync(join(dir, '.nerv/nerv.sqlite'));
  data.exec(
    'PRAGMA user_version=5;CREATE TABLE worker_jobs(state TEXT);CREATE TABLE kaji_outbox(done TEXT);CREATE TABLE worker_legacy_outbox(state TEXT)',
  );
  data.close();
  file('.nerv/token', 'n'.repeat(32));
  const run = (code: string, node: string): string =>
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `Object.defineProperty(process, 'platform', { value: '${platform}' });
         Object.defineProperty(process, 'execPath', { value: ${JSON.stringify(node)} });
         const home = ${JSON.stringify(join(dir, '.nerv'))};
         ${code}`,
      ],
      { env: { HOME: dir, PATH: join(dir, 'bin') }, encoding: 'utf8' },
    ).trim();
  return {
    dir,
    cellar,
    opt: join(dir, 'brew/opt/node/bin/node'),
    definition: join(
      dir,
      platform === 'darwin' ? 'Library/LaunchAgents/io.nerv.agent.plist' : '.config/systemd/user/nerv.service',
    ),
    render: (node: string) => renderService(platform, join(dir, '.nerv'), join(dir, '.nerv-app'), node),
    file,
    install: (node: string) => run(`(await import(${src('service.ts')})).service('install', home);`, node),
    /** The Node the lifecycle builds its expected definition from. */
    lifecycleNode: (node: string) =>
      run(
        platform === 'darwin'
          ? `console.log((await import(${src('node-lifecycle-mac.ts')})).macServiceHost(home).context.node);`
          : `console.log((await import(${src('node-lifecycle-linux.ts')})).linuxServiceHost(home).context.node);`,
        node,
      ),
    /** The blockers of a start and an update plan: the real host and adapter, with only the outside programs answered. */
    blockers: (node: string): Record<'start' | 'update', string[]> =>
      JSON.parse(
        run(
          `const m = await import(${src('node-lifecycle-execution.ts')});
           const mac = ${platform === 'darwin'};
           const c = (mac ? m.macServiceHost : m.linuxServiceHost)(home).context;
           const git = { 'rev-parse': 'a'.repeat(40), remote: 'https://github.com/voidbrain/nerv.git', diff: 'README.md\\0', 'cat-file': 'commit' };
           const run = async (program, args) => {
             if (program === c.node) return { status: 0, err: '', out: 'v24.0.0' };
             if (program === 'git') return { status: 0, err: '', out: git[args[2]] ?? '' };
             if (program === 'launchctl' && args[1] !== 'gui/' + c.uid) return { status: 113, err: 'Could not find service', out: '' };
             return { status: 0, err: '', out: program === 'systemctl' ? 'LoadState=not-found' : '' };
           };
           const host = (mac ? m.macServiceAdapter : m.linuxServiceAdapter)(c, run);
           const start = await m.planService(host, 'start');
           const update = await m.planService(host, 'update', 'b'.repeat(40));
           console.log(JSON.stringify({ start: start.blockers, update: update.blockers }));`,
          node,
        ),
      ),
    /** The serviceNode part of a real `nerv doctor`. */
    doctor: (node: string): { warning: string; fix: string } | undefined =>
      JSON.parse(
        run(
          `(await import('node:fs')).rmSync(home + '/nerv.sqlite', { force: true }); process.env.NERV_HOME = home; process.argv = [process.execPath, 'cli.ts', 'doctor']; await import(${src('cli.ts')});`,
          node,
        ),
      ).serviceNode,
    /** What brew upgrade does: a new version folder, the link moved to it, the old folder removed. */
    upgrade: () => {
      const upgraded = file('brew/Cellar/node/2.0.0/bin/node', '#!/bin/sh\n', 0o755);
      rmSync(join(dir, 'brew/opt/node'));
      symlinkSync('../Cellar/node/2.0.0', join(dir, 'brew/opt/node'));
      rmSync(join(dir, 'brew/Cellar/node/1.0.0_1'), { recursive: true });
      return upgraded;
    },
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

for (const platform of ['darwin', 'linux'] as const) {
  test(`B-539: a ${platform} service installed with Homebrew's Node survives a Node upgrade`, supported, () => {
    const f = fixture(platform);
    try {
      f.install(f.cellar);
      assert.equal(readFileSync(f.definition, 'utf8'), f.render(f.opt), 'the definition names the opt link');
      assert.ok(readFileSync(join(f.dir, '.local/bin/nerv'), 'utf8').includes(f.opt), 'so does the nerv command');
      assert.equal(f.lifecycleNode(f.cellar), f.opt, 'the lifecycle recognises the definition');

      assert.deepEqual(f.blockers(f.cellar), { start: [], update: [] }, 'start and update can be planned');

      const upgraded = f.upgrade();
      assert.ok(existsSync(f.opt), 'the Node of the definition still exists');
      assert.equal(f.lifecycleNode(upgraded), f.opt, 'the lifecycle still recognises it');
      assert.deepEqual(f.blockers(upgraded), { start: [], update: [] }, 'and they still can after it');
    } finally {
      f.close();
    }
  });

  test(`B-539: a ${platform} definition that already names the Cellar path stays NERV's own`, supported, () => {
    const f = fixture(platform);
    try {
      f.file(f.definition.slice(f.dir.length + 1), f.render(f.cellar));
      assert.equal(f.lifecycleNode(f.cellar), f.cellar);
    } finally {
      f.close();
    }
  });
}

test('B-539: a Node with no Homebrew link keeps its own path', supported, () => {
  const f = fixture('darwin');
  try {
    const nvm = f.file('.nvm/versions/node/v1.0.0/bin/node', '#!/bin/sh\n', 0o755);
    assert.equal(f.lifecycleNode(nvm), nvm);
    rmSync(join(f.dir, 'brew/opt/node'));
    f.install(f.cellar);
    assert.equal(readFileSync(f.definition, 'utf8'), f.render(f.cellar));
  } finally {
    f.close();
  }
});

test('B-539: a Homebrew link that leaves its own folder is refused', supported, () => {
  const f = fixture('darwin');
  try {
    f.install(f.cellar);
    f.file('elsewhere/bin/node', '#!/bin/sh\n', 0o755);
    rmSync(join(f.dir, 'brew/opt/node'));
    symlinkSync(join(f.dir, 'elsewhere'), join(f.dir, 'brew/opt/node'));
    const { start, update } = f.blockers(f.cellar);
    for (const blockers of [start, update]) assert.match(blockers.join('\n'), /Node executable failed ownership/);
  } finally {
    f.close();
  }
});

test('B-539: when the Node of the definition is gone, the plan gives the reinstall, not that Node', supported, () => {
  const f = fixture('darwin');
  try {
    f.file(f.definition.slice(f.dir.length + 1), f.render(f.cellar));
    const text = f.blockers(f.upgrade()).start.join('\n');
    const cli = `'${f.opt}' --use-system-ca '${join(f.dir, '.nerv-app/src/cli.ts')}' service`;
    assert.ok(text.includes(`${f.cellar}, which is gone`), text);
    assert.ok(text.includes(`${cli} uninstall && ${cli} install`), text);
    assert.ok(!text.includes(`'${f.cellar}'`), 'it never says to run the removed Node');
  } finally {
    f.close();
  }
});

for (const platform of ['darwin', 'linux'] as const)
  test(
    `B-539: nerv doctor warns while a ${platform} definition names a version Homebrew will remove`,
    supported,
    () => {
      const f = fixture(platform);
      try {
        f.file(f.definition.slice(f.dir.length + 1), f.render(f.cellar));
        const cli = `'${f.opt}' --use-system-ca '${join(f.dir, '.nerv-app/src/cli.ts')}' service`;
        const before = f.doctor(f.cellar);
        assert.match(before?.warning ?? '', /Homebrew removes/);
        assert.equal(before?.fix, `${cli} uninstall && ${cli} install`);
        assert.match(f.doctor(f.upgrade())?.warning ?? '', /is gone/);
        writeFileSync(f.definition, f.render(f.opt));
        assert.equal(f.doctor(f.cellar), undefined);
      } finally {
        f.close();
      }
    },
  );
