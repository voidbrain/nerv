// B-568: enrolling the bases is a test's setup, so it does not share the service's 5 s limit on a slow machine.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import type { SignedRecord } from '../src/kaji.ts';
import { enrolBases, type Enrolling } from './fixtures/enrol.ts';

it('B-568: the helper enrols on a machine that needs 8 s for it, and leaves every other call its limit', async () => {
  // Answers as the scheduler process would on that machine: a call with less time than it needs is given up.
  const nervous: Enrolling['nervous'] = {
    call: async (method, _params, timeoutMs = 5000) => {
      if (timeoutMs < 8000) throw new Error(`nervous ${method} timed out after ${timeoutMs} ms`);
      return 1;
    },
  };
  const slow: Enrolling = {
    nervous,
    kaji: { add: async (records) => (await nervous.call('kaji.add', { records })) as number },
  };
  const records: SignedRecord[] = [];
  await assert.rejects(slow.kaji.add(records), /kaji\.add timed out after 5000 ms/);
  assert.equal(await enrolBases(slow, records), 1);
  await assert.rejects(slow.nervous.call('kaji.bases'), /kaji\.bases timed out after 5000 ms/);
  await assert.rejects(slow.kaji.add(records), /timed out after 5000 ms/, 'the limit is back after the setup');
});

it('B-568: every test enrols bases through the helper', () => {
  const dir = new URL('.', import.meta.url);
  const direct = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .map((f) => f.replaceAll('\\', '/'))
    .filter((f) => f.endsWith('.ts') && !['enrol-fixture.test.ts', 'fixtures/enrol.ts'].includes(f))
    .filter((f) => /\bkaji\.add\b/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(direct, [], 'these call kaji.add with the 5 s limit: use enrolBases (test/fixtures/enrol.ts)');
});
