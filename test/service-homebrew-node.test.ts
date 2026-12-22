import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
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
import test from 'node:test';
import { renderService } from '../src/service.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const src = (file: string) => JSON.stringify(new URL(`../src/${file}`, import.meta.url).href);

/** A home, an install folder and a Homebrew prefix that are all fakes; the only programs on PATH are two stubs. */
function fixture(platform: 'darwin' | 'linux') {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b538-')));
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
  file('.nerv/config.json', '{}\n');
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
    close: () => rmSync(dir, { recursive: true, force: true }),
  };
}

for (const platform of ['darwin', 'linux'] as const) {
  test(`B-538: a ${platform} service installed with Homebrew's Node survives a Node upgrade`, supported, () => {
    const f = fixture(platform);
    try {
      f.install(f.cellar);
      assert.equal(readFileSync(f.definition, 'utf8'), f.render(f.opt), 'the definition names the opt link');
      assert.ok(readFileSync(join(f.dir, '.local/bin/nerv'), 'utf8').includes(f.opt), 'so does the nerv command');
      assert.equal(f.lifecycleNode(f.cellar), f.opt, 'the lifecycle recognises the definition');

      // brew upgrade: a new version folder, the link moved to it, the old folder removed.
      const upgraded = f.file('brew/Cellar/node/2.0.0/bin/node', '#!/bin/sh\n', 0o755);
      rmSync(join(f.dir, 'brew/opt/node'));
      symlinkSync('../Cellar/node/2.0.0', join(f.dir, 'brew/opt/node'));
      rmSync(join(f.dir, 'brew/Cellar/node/1.0.0_1'), { recursive: true });
      assert.ok(existsSync(f.opt), 'the Node of the definition still exists');
      assert.equal(f.lifecycleNode(upgraded), f.opt, 'the lifecycle still recognises it');
    } finally {
      f.close();
    }
  });

  test(`B-538: a ${platform} definition that already names the Cellar path stays NERV's own`, supported, () => {
    const f = fixture(platform);
    try {
      f.file(f.definition.slice(f.dir.length + 1), f.render(f.cellar));
      assert.equal(f.lifecycleNode(f.cellar), f.cellar);
    } finally {
      f.close();
    }
  });
}

test('B-538: a Node with no Homebrew link keeps its own path', supported, () => {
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
