// F-258-T10: whether the process that began a round still works, asked of real processes: its number alone is not enough.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { bornAt, processGone, SELF } from '../src/process-gone.ts';

const HOUR = 3_600_000;
/** The answer once the system has given it: a cold PowerShell on a busy Windows has 60 s (POWERSHELL_MS), so this waits longer. */
async function answer(known: readonly [number, number], read = bornAt): Promise<boolean | null> {
  for (let n = 0; n < 700; n++) {
    const said = processGone(known, read);
    if (said !== null) return said;
    await pause(100);
  }
  return null;
}

test(
  'a process that works is not gone, one that ended is, and one with its number and another start is',
  { timeout: 150_000 },
  async (t) => {
    assert.equal(processGone(SELF), false);
    assert.equal(processGone([SELF[0], SELF[1] - HOUR]), true, 'NERV itself got the number of the one before');
    const other = spawn(process.execPath, ['-e', 'console.log(performance.timeOrigin); setInterval(() => {}, 1000)']);
    t.after(() => other.kill('SIGKILL'));
    const over = once(other, 'exit');
    const [said] = (await once(other.stdout, 'data')) as [Buffer];
    const born = Number(String(said));
    assert.equal(await answer([other.pid!, born]), false);
    assert.equal(await answer([other.pid!, born - HOUR]), true);
    other.kill('SIGKILL');
    await over;
    assert.equal(processGone([other.pid!, born]), true);
  },
);

test('a start that cannot be read is no answer, and is asked again; a known one is not asked at every look', async (t) => {
  const other = [process.ppid, 1] as const;
  let asked = 0;
  const unread = async () => (asked++, undefined);
  for (let n = 1; n <= 3; n++) {
    assert.equal(processGone(other, unread), null);
    await pause(5);
    assert.equal(asked, n);
  }
  const same = async () => (asked++, other[1]);
  assert.equal(processGone(other, same), null);
  await pause(5);
  for (let n = 0; n < 5; n++) assert.equal(processGone(other, same), false);
  assert.equal(asked, 4);
  // An answer of long ago is none: the number may have come round since.
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
  assert.equal(
    processGone(other, async () => (asked++, HOUR)),
    null,
  );
  await new Promise(setImmediate);
  assert.equal(processGone(other, same), true);
  assert.equal(asked, 5);
});
