// @ts-check
// B-369-T06: the River fixture runs its queue commands in one process (test/fixtures/queue-commands.mjs). Here the real
// CLI is started as a process of its own for each command, and both ways must leave the same batches. Neutral data.
import { after, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { queueCommands } from './fixtures/queue-commands.mjs';

/** @type {string[]} */
const homes = [];
after(() => homes.forEach((home) => rmSync(home, { recursive: true, force: true })));
const newHome = () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-commands-'));
  homes.push(home);
  return home;
};
const cli = (/** @type {string} */ home, /** @type {string[]} */ ...args) =>
  spawnSync(process.execPath, ['src/cli.ts', 'queue', ...args], {
    env: { ...process.env, HOME: home, NERV_HOME: home, NERV_PORT: '9' },
    encoding: 'utf8',
  });
const steps = (/** @type {number} */ from, /** @type {number} */ n) =>
  Array.from({ length: n }, (_, i) => `alpha:F-001-T${String(from + i).padStart(2, '0')}`);
const COMMANDS = [
  ['1', 'freeze', ...steps(1, 10)],
  ['1', 'done', 'alpha:F-001-T01', '--pr', '9'],
  ['1', 'done', 'alpha:F-001-T02', '--pr', '9'],
  ['2', 'freeze', ...steps(11, 10)],
  ['3', 'freeze', ...steps(21, 4)],
];
/** The queues as the CLI says them, each moment as a plain word. */
const queues = (/** @type {string} */ home) =>
  ['1', '2', '3'].map((q) => {
    const r = cli(home, q, '--json');
    assert.equal(r.status, 0, r.stderr);
    return /** @type {{ steps: { state: string }[] }} */ (
      JSON.parse(r.stdout.replace(/"\d{4}-\d\d-\d\dT[\d:.]+Z"/g, '"a moment"'))
    );
  });

it('one process leaves the same batches as a start of the CLI for each command', () => {
  const each = newHome(),
    one = newHome();
  for (const command of COMMANDS) {
    const r = cli(each, ...command);
    assert.equal(r.status, 0, r.stderr);
  }
  queueCommands({ home: one, commands: COMMANDS });
  const said = queues(one);
  assert.deepEqual(said, queues(each));
  assert.deepEqual(
    said.map((q) => q.steps.length),
    [10, 10, 4],
  );
  assert.equal(said[0]?.steps.filter((s) => s.state === 'done').length, 2);
});

it('a command that fails stops the ones after it, and the CLI says why', () => {
  const home = newHome();
  assert.throws(
    () => queueCommands({ home, commands: [COMMANDS[0] ?? [], ['1', 'done', 'alpha:F-009-T99'], COMMANDS[3] ?? []] }),
    /at: queue 1 done alpha:F-009-T99/,
  );
  assert.equal(queues(home)[0]?.steps.length, 10);
  assert.doesNotMatch(cli(home, '2', '--json').stdout, /F-001-T11/);
});
