// B-436-T11: when the nervous process answered nobody for a while, one line says what held it, for how long and how busy
// the Mac is, and never what a request said. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { it } from 'node:test';
import { HeldWatch, syncChildName } from '../src/held-watch.ts';
import { ProcessClient } from '../src/process-client.ts';
import { Store } from '../src/store.ts';

const watched = () => {
  const t = { now: 0, cpu: 0 };
  const lines: string[] = [];
  const watch = new HeldWatch((line) => lines.push(line), {
    now: () => t.now,
    cpu: () => t.cpu,
    load: () => '36.4 on 12 cores',
  });
  /** The look that is due every quarter of a second, late by what ran since. */
  const look = () => {
    t.now += 250;
    watch.look();
  };
  return { t, lines, watch, look };
};

it('names what ran, longest first, without counting a part twice, and what is not known', () => {
  const { t, lines, watch, look } = watched();
  look();
  watch.run('approvals.decide', () => {
    t.now += 300;
    watch.run('git rev-list', () => (t.now += 1200));
    watch.run('git rev-list', () => (t.now += 1000));
  });
  t.now += 500;
  t.cpu += 400;
  look();
  assert.deepEqual(lines, [
    'The nervous process answered nobody for 3.0 s: git rev-list 2.2 s, approvals.decide 0.3 s, not known 0.5 s. It used 0.4 s of processor time; load 36.4 on 12 cores.',
  ]);
});

it('a short hold says nothing, a part that throws counts, and one line a minute counts the others', () => {
  const { t, lines, watch, look } = watched();
  look();
  watch.run('coding.list', () => (t.now += 1500));
  look();
  assert.deepEqual(lines, []);
  const hold = () => {
    assert.throws(() =>
      watch.run('coding.list', () => {
        t.now += 4000;
        throw new Error('Invented failure');
      }),
    );
    look();
  };
  hold();
  hold();
  hold();
  assert.equal(lines.length, 1);
  t.now += 250;
  watch.look();
  for (let i = 0; i < 240; i++) look();
  hold();
  assert.equal(lines.length, 2);
  assert.match(
    lines[1]!,
    /^The nervous process answered nobody for 4\.0 s: coding\.list 4\.0 s\. .* \(2 more since the last line\)$/,
  );
});

it('a Mac that slept is not a held process', () => {
  const { t, lines, look } = watched();
  look();
  t.now += 8 * 3_600_000;
  look();
  assert.deepEqual(lines, []);
});

it('a child process is named by its program and command word only', () => {
  assert.equal(
    syncChildName('git', ['-C', '/Users/someone/secret', '-c', 'a.b=c', 'rev-list', '--count', 'x']),
    'git rev-list',
  );
  assert.equal(syncChildName('/bin/ps', ['-o', 'lstart=', '-p', '1']), 'ps');
  assert.equal(syncChildName('gh', ['pr', 'review', 'a-branch']), 'gh pr');
  assert.equal(syncChildName('/opt/node', ['/Users/someone/tool.mjs', 'text']), 'node');
  assert.equal(syncChildName('git', undefined), 'git');
});

it('a command given as one string is named by its program only', () => {
  const secret = 'an-invented-secret';
  assert.equal(syncChildName(`git commit -m ${secret}`, undefined), 'git');
  assert.equal(syncChildName(`/usr/bin/git -C /Users/someone/${secret} log`, []), 'git');
  assert.equal(syncChildName(`TOKEN=${secret} TZ=UTC node tool.mjs /a/${secret}`, undefined), 'node');
  assert.equal(syncChildName(`"/Users/someone/${secret} folder/tool" --now`, undefined), 'a command');
  assert.equal(syncChildName(`TOKEN="${secret} ${secret}" node`, undefined), 'a command');
  assert.equal(syncChildName(`/bin/echo;${secret}`, undefined), 'a command');
  assert.equal(syncChildName('', undefined), 'a command');
  assert.equal(syncChildName(`TOKEN="a ${secret} b" node`, undefined), 'a command');
  assert.equal(syncChildName(`/Users/someone/${secret} folder/tool`, []), 'a command', 'a path with a space in it');
});

it(
  'the join: another program holds the database, and the real process says which call waited',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-held-'));
    const path = join(dir, 'nerv.sqlite');
    new Store(path).close();
    const client = new ProcessClient(new URL('../src/nervous-process.ts', import.meta.url), [path], 'nervous', 20_000);
    const other = new DatabaseSync(path);
    try {
      await client.call('runtime.ping');
      let said = '';
      const line = new Promise<void>((done) => {
        client.child.stderr!.on('data', (chunk: Buffer) => {
          said += chunk.toString();
          if (said.includes('answered nobody')) done();
        });
      });
      other.exec('BEGIN IMMEDIATE');
      const added = client.call('reminders.add', { title: 'An invented secret', due: '2030-01-01T10:00:00.000Z' });
      await new Promise((wait) => setTimeout(wait, 3500));
      other.exec('ROLLBACK');
      await added;
      await line;
      assert.match(said, /answered nobody for \d+\.\d s: .*reminders\.add \d+\.\d s.*load \d/);
      assert.doesNotMatch(said, /invented secret/i);
    } finally {
      other.close();
      await client.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
