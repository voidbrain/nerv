import assert from 'node:assert/strict';
import test from 'node:test';
import { checkNumbers, startNumberCheck } from '../src/number-check.ts';

test('a shown number that differs from its source is a finding with both values', async () => {
  const found = await checkNumbers([{ name: 'open jobs', shown: () => 4, source: () => 5 }]);
  assert.deepEqual(found, [{ name: 'open jobs', kind: 'differs', shown: 4, source: 5 }]);
});

test('numbers that agree are no finding', async () => {
  assert.deepEqual(await checkNumbers([{ name: 'open jobs', shown: () => 4, source: async () => 4 }]), []);
});

test('a source that does not answer is said, never equal', async () => {
  const none = await checkNumbers([{ name: 'a', shown: () => 0, source: () => null }]);
  assert.equal(none[0]?.kind, 'no-source');
  const thrown = await checkNumbers([
    {
      name: 'b',
      shown: () => 0,
      source: () => {
        throw new Error('down');
      },
    },
  ]);
  assert.equal(thrown[0]?.kind, 'no-source');
  assert.match(String((thrown[0] as { why?: string }).why), /down/);
});

test('the daily check says each finding once per run and stops', async () => {
  const lines: string[] = [];
  const stop = startNumberCheck(
    () => [{ name: 'x', shown: () => 1, source: () => 2 }],
    (line) => lines.push(line),
    5,
  );
  await new Promise((r) => setTimeout(r, 30));
  stop();
  assert.ok(lines.length >= 1);
  assert.match(lines[0] ?? '', /x.*1.*2/);
});
