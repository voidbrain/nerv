// B-493-T07: tools/agy-shared-rules.mjs moves the allow rules agy shares with the Antigravity app, which also apply to a
// NERV job, into agy's own settings, which a job replaces. Invented settings only, in a home folder of the test's own.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

const homes: string[] = [];
afterEach(() => homes.splice(0).forEach((home) => rmSync(home, { recursive: true, force: true })));

function setup(shared: object | string, own?: object) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-agy-rules-'));
  homes.push(home);
  const files = {
    shared: join(home, '.gemini', 'config', 'config.json'),
    own: join(home, '.gemini', 'antigravity-cli', 'settings.json'),
  };
  for (const [path, value] of [
    [files.shared, shared],
    [files.own, own],
  ] as const) {
    if (!value) continue;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    chmodSync(path, 0o600);
  }
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, '..', 'tools', 'agy-shared-rules.mjs'), ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home },
    });
  const read = (file: keyof typeof files) => JSON.parse(readFileSync(files[file], 'utf8'));
  return { files, run, read };
}
const SHARED = {
  plugins: { a: 1 },
  userSettings: {
    contrast: 'x',
    globalPermissionGrants: {
      allow: ['command(gh)', 'command(git add)', 'command(node --test test/a.test.ts)'],
      deny: ['d'],
    },
  },
};
const OWN = { model: 'm', permissions: { allow: ['command(git add)', 'command(ls)'], ask: ['q'] } };

describe('B-493-T07 agy-shared-rules', () => {
  it('moves the rules once, keeps everything else and the file modes, and undoes both files', () => {
    const t = setup(SHARED, OWN);
    const before = [readFileSync(t.files.shared, 'utf8'), readFileSync(t.files.own, 'utf8')];
    const moved = t.run();
    assert.equal(moved.status, 0, moved.stderr);
    assert.match(moved.stdout, /command\(gh\)/);
    assert.deepEqual(t.read('own'), {
      model: 'm',
      permissions: {
        allow: ['command(git add)', 'command(ls)', 'command(gh)', 'command(node --test test/a.test.ts)'],
        ask: ['q'],
      },
    });
    assert.deepEqual(t.read('shared'), {
      plugins: { a: 1 },
      userSettings: { contrast: 'x', globalPermissionGrants: { allow: [], deny: ['d'] } },
    });
    if (process.platform !== 'win32') assert.equal(statSync(t.files.own).mode & 0o777, 0o600);
    // Nothing to move: the copies stay those from before the move.
    assert.match(t.run().stdout, /Nothing to move/);
    assert.equal(t.run('--undo').status, 0);
    assert.deepEqual([readFileSync(t.files.shared, 'utf8'), readFileSync(t.files.own, 'utf8')], before);
  });

  it('leaves out the rules that name one file, folder or branch with --general, and says so', () => {
    const t = setup(SHARED, OWN);
    assert.match(t.run('--general').stdout, /Left out.*\n.*command\(node --test test\/a\.test\.ts\)/);
    assert.deepEqual(t.read('own').permissions.allow, ['command(git add)', 'command(ls)', 'command(gh)']);
    assert.deepEqual(t.read('shared').userSettings.globalPermissionGrants.allow, []);
  });

  it("makes agy's own list when it has none", () => {
    const t = setup(SHARED, { model: 'm' });
    assert.equal(t.run('--general').status, 0);
    assert.deepEqual(t.read('own').permissions.allow, ['command(gh)', 'command(git add)']);
  });

  it('changes nothing when it cannot read a file, or gets a word it does not know', () => {
    const broken = setup('{', OWN);
    assert.equal(broken.run().status, 1);
    assert.deepEqual(broken.read('own'), OWN);
    const odd = setup({ userSettings: { globalPermissionGrants: { allow: [1] } } }, OWN);
    assert.equal(odd.run().status, 1);
    const t = setup(SHARED, OWN);
    assert.equal(t.run('--genral').status, 1);
    assert.deepEqual(t.read('shared'), SHARED);
    assert.equal(existsSync(`${t.files.shared}.before-nerv`), false);
    assert.equal(t.run('--undo').status, 1, 'nothing to undo');
  });
});
