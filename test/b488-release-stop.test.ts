// B-488: with a held stop that did not finish, `nerv update` and `nerv update --release-stop FENCE` were refused by the
// startup guard before they could name or release it. The real cli.ts runs here, with an invented home and stand-ins for
// the service manager, ps and git first on PATH: nothing asks or changes this machine's own service.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Store } from '../src/store.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const root = join(import.meta.dirname, '..');

const freePort = () =>
  new Promise<number>((done) => {
    const taken = createServer().listen(0, '127.0.0.1', () => {
      const { port } = taken.address() as { port: number };
      taken.close(() => done(port));
    });
  });

/** A home whose journal is held by `action`, which its handler, a process that has ended, left uncertain. */
async function heldBy(action: 'stop' | 'install') {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b488-')));
  const [bin, source, data] = [join(home, 'bin'), join(home, 'source'), join(home, '.nerv')];
  for (const dir of [bin, data, join(source, 'src')]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(source, 'src/cli.ts'), '');
  writeFileSync(join(source, 'package.json'), '{}');
  const keys = generateKeyPairSync('ed25519');
  const config = { port: await freePort(), base: { id: 'BASE-01', name: 'Neutral fixture' } };
  for (const [name, text] of Object.entries({
    'config.json': JSON.stringify(config),
    token: 'neutral-fixture-token-of-invented-letters',
    'base-key': keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    'base.pub': keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
  }))
    writeFileSync(join(data, name), text, { mode: 0o600 });
  new Store(join(data, 'nerv.sqlite'), undefined, { home: data }).close();
  const script = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> '${home}/calls'\n${body}\n`, { mode: 0o755 });
  script('launchctl', `case "$2" in */io.*) echo 'Could not find service' >&2; exit 113;; esac`);
  script('systemctl', `case "$*" in *show-environment*) exit 0;; esac\necho 'LoadState=not-found'`);
  script('ps', 'exit 0');
  script(
    'git',
    `case "$*" in *'rev-parse HEAD') echo ${'a'.repeat(40)};; *'get-url origin') echo https://github.com/voidbrain/nerv.git;; *'status --porcelain') ;; *) exit 1;; esac`,
  );
  const left = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { serviceFixture } from './test/mac-service-fixture.ts';
       import { applyService, planService, serviceReceipt } from './src/node-lifecycle-execution.ts';
       const f = serviceFixture(${JSON.stringify(home)});
       if ('${action}' === 'stop') {
         const install = await planService(f.host, 'install');
         await applyService(f.host, install, install.digest);
       }
       if (process.platform === 'linux') f.host.kind = 'linux-service';
       f.setPids([process.pid]);
       f.setBeforeCommand(() => { f.setManager(false); throw Error('neutral: it did not finish'); });
       const plan = await planService(f.host, '${action}');
       await applyService(f.host, plan, plan.digest).catch(() => undefined);
       console.log(JSON.stringify(serviceReceipt(f.host, plan.digest)));`,
    ],
    { cwd: root, encoding: 'utf8', timeout: 60_000 },
  );
  assert.equal(left.status, 0, left.stderr);
  const receipt = JSON.parse(left.stdout.trim().split('\n').at(-1)!) as { state: string; fence: number };
  assert.equal(receipt.state, 'uncertain');
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NERV_')));
  const cli = (...args: string[]) => {
    const ran = spawnSync(process.execPath, ['src/cli.ts', ...args], {
      cwd: root,
      env: { ...env, HOME: home, NERV_HOME: data, NERV_INSTALL: source, PATH: `${bin}:${env.PATH}` },
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { status: ran.status, text: ran.stdout + ran.stderr };
  };
  return {
    cli,
    fence: receipt.fence,
    journal() {
      const db = new DatabaseSync(join(home, '.nerv-lifecycle/journal.sqlite'), { readOnly: true });
      try {
        const states = db.prepare('SELECT receipt FROM operations').all() as { receipt: string }[];
        return {
          held: db.prepare('SELECT fence FROM resource').all().length === 1,
          states: states.map((r) => (JSON.parse(r.receipt) as { state: string }).state).sort(),
        };
      } finally {
        db.close();
      }
    },
    /** What was asked of the service manager, besides reading. */
    changes: () =>
      existsSync(join(home, 'calls'))
        ? readFileSync(join(home, 'calls'), 'utf8')
            .split('\n')
            .filter((c) => /^(launchctl (?!print)|systemctl (?!--user show))/.test(c))
        : [],
    close: () => rmSync(home, { recursive: true, force: true }),
  };
}
const FENCED = /Lifecycle operation is unresolved/;

test(
  'B-488: nerv update names a stop that did not finish, and --release-stop with its fence releases it',
  supported,
  async () => {
    const h = await heldBy('stop');
    try {
      const named = h.cli('update');
      assert.doesNotMatch(named.text, FENCED);
      assert.match(named.text, new RegExp(`Run nerv update --release-stop ${h.fence} to release it`));
      assert.equal(named.status, 1);

      const wrong = h.cli('update', '--release-stop', String(h.fence + 1));
      assert.doesNotMatch(wrong.text, /Released the stop/);
      assert.deepEqual(h.journal(), { held: true, states: ['completed', 'uncertain'] });

      // Every other command stays fenced, also the other forms of update.
      for (const args of [
        ['init', '--no-model-setup'],
        ['update', '--check'],
        ['update', '--background'],
        ['update', '--cancel-drain'],
      ])
        assert.match(h.cli(...args).text, FENCED, args.join(' '));

      const released = h.cli('update', '--release-stop', String(h.fence));
      assert.match(released.text, new RegExp(`Released the stop at fence ${h.fence}`));
      assert.deepEqual(h.journal(), { held: false, states: ['completed', 'released'] });
      assert.deepEqual(h.changes(), []);
    } finally {
      h.close();
    }
  },
);

test(
  'B-488: any other held operation still fences nerv update; --confirm-running answers for itself',
  supported,
  async () => {
    const h = await heldBy('install');
    try {
      assert.match(h.cli('update').text, FENCED);
      assert.match(h.cli('update', '--release-stop', String(h.fence)).text, FENCED);
      const confirm = h.cli('update', '--confirm-running', String(h.fence));
      assert.doesNotMatch(confirm.text, FENCED);
      assert.match(confirm.text, /Nothing was changed/);
      assert.deepEqual(h.journal(), { held: true, states: ['uncertain'] });
      assert.deepEqual(h.changes(), []);
    } finally {
      h.close();
    }
  },
);
