// F-138-T01: `nerv credentials list` names every credential kind with its place and last rotation, never a value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { initialize, readToken } from '../src/config.ts';
import { Store } from '../src/store.ts';

const cli = (home: string, args: string[], input?: string, env: Record<string, string | undefined> = {}) =>
  spawnSync(process.execPath, ['src/cli.ts', ...args, ...(input ? ['--stdin'] : [])], {
    cwd: process.cwd(),
    env: { ...process.env, NERV_HOME: home, NERV_TOKEN: undefined, ...env },
    input: input ? input + '\n' : undefined,
    encoding: 'utf8',
  });

test('F-138-T01: credentials list shows every kind, its place and last rotation, and no value, prefix or hash', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-credentials-list-'));
  initialize(home);
  const telegram = '123456:abcdefghijklmnopqrstuvwxyzABCDE';
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const vapid = store.getOrGenerateVapidKeys();
  store.close();
  try {
    assert.equal(cli(home, ['credentials', 'rotate', 'telegram'], telegram).status, 0);
    utimesSync(join(home, 'telegram-token'), new Date('2030-01-02T10:00:00Z'), new Date('2030-01-02T10:00:00Z'));
    const listed = cli(home, ['credentials', 'list']);
    assert.equal(listed.status, 0, listed.stderr);
    const out = listed.stdout + listed.stderr;
    const line = (name: string) => out.split('\n').find((l) => l.startsWith(name + ' ')) ?? '';
    assert.match(
      line('admin'),
      new RegExp(`${join(home, 'token').replace(/[\\/.]/g, '\\$&')}.*rotated \\d{4}-\\d{2}-\\d{2}`),
    );
    assert.match(line('telegram'), /telegram-token.*rotated 2030-01-02/);
    assert.match(line('cloud'), /anthropic-key.*not set/);
    assert.match(line('gmail'), /gmail-credentials\.json.*not set/);
    assert.match(line('web-push'), /nerv\.sqlite.*created \d{4}-\d{2}-\d{2}/);
    for (const secret of [readToken(home), telegram, vapid.privateKey]) {
      assert.ok(!out.includes(secret), 'a value was printed');
      assert.ok(!out.includes(secret.slice(0, 6)), 'a prefix was printed');
      for (const hash of ['sha256', 'sha1', 'md5'])
        assert.ok(!out.includes(createHash(hash).update(secret).digest('hex').slice(0, 12)), 'a hash was printed');
    }
    const fromEnv = cli(home, ['credentials', 'list'], undefined, { NERV_TOKEN: 'e'.repeat(32) }).stdout;
    assert.match(fromEnv, /^admin .*NERV_TOKEN \(environment\).*rotation unknown/m);
    assert.ok(!fromEnv.includes('e'.repeat(6)), 'the environment value was printed');

    // Rotation through the existing command moves the date.
    assert.equal(cli(home, ['credentials', 'rotate', 'telegram'], telegram.replace('abc', 'xyz')).status, 0);
    assert.doesNotMatch(cli(home, ['credentials', 'list']).stdout, /rotated 2030-01-02/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
