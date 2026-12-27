import test from 'node:test';
import assert from 'node:assert/strict';
import { PrinterWatch, panelPrinter } from '../src/printer-watch.ts';
import type { PrinterReading } from '../src/printer-status.ts';

const settled = () => new Promise((done) => setImmediate(done));
const MINUTE = 60_000;

test('F-011-T09: each state of the printer in one word, and never more than the panel needs', () => {
  const word = (state: string) => panelPrinter({ state }, 0).printerState?.state;
  assert.deepEqual(['OFFLINE', 'IDLE', 'PREPARE', 'SLICING', 'RUNNING', 'PAUSE', 'FINISH', 'FAILED'].map(word), [
    // Off, or not on the network: NERV cannot know which. A panel of before reads a word it does not know as "no reading".
    'no-answer',
    'ready',
    'preparing',
    'preparing',
    'printing',
    'paused',
    'done',
    'stopped',
  ]);
  // F-011: the printer says FAILED also for a print stopped by hand; only an error of its own is a failure.
  const ended = (faults?: string[]) =>
    panelPrinter({ state: 'FAILED', ...(faults ? { faults } : {}) }, 0).printerState?.state;
  assert.equal(ended([]), 'stopped');
  assert.equal(ended(['0300-400C']), 'stopped');
  assert.equal(ended(['0300-400C', 'HMS_0300_0100_0001_0007']), 'stopped');
  assert.equal(ended(['0300-800A']), 'failed');
  // The base that has the printer does not answer: the printer may well be on.
  for (const s of ['BASE_OFFLINE', 'BASE_OLD', 'NOCODE', 'UNREADABLE', 'NEW_WORD', 'constructor'])
    assert.equal(word(s), 'unknown', s);
  assert.deepEqual(panelPrinter({ state: 'NONE' }, 0), { printer: null, printerState: null });
  const paused: PrinterReading = {
    state: 'PAUSE',
    percent: 62,
    minutesLeft: 41,
    nozzle: 220,
    faults: ['0300-0100'],
    print: { name: 'invented part', id: 'a'.repeat(32) },
  };
  assert.deepEqual(panelPrinter(paused, 130_900), {
    printer: { percent: 62, minutes: 41 },
    printerState: { state: 'paused', ageS: 130 },
  });
  assert.equal(panelPrinter({ state: 'FINISH', percent: 100, minutesLeft: 0 }, 0).printer, null);
  assert.equal(panelPrinter({ state: 'RUNNING', percent: 5 }, 0).printer, null);
});

test('F-011-T09: the printer is asked at most every five minutes, one reading at a time, and only while someone looks', async () => {
  let now = 0;
  let asked = 0;
  let answer: (r: PrinterReading) => void = () => {};
  const watch = new PrinterWatch(
    () => {
      asked++;
      return new Promise((done) => (answer = done));
    },
    () => now,
  );
  assert.equal(watch.view().printerState, null);
  now += 10 * MINUTE;
  watch.view();
  assert.equal(asked, 1); // the first is still on its way
  answer({ state: 'RUNNING', percent: 10, minutesLeft: 90 });
  await settled();
  now += 4 * MINUTE;
  assert.deepEqual(watch.view(), {
    printer: { percent: 10, minutes: 90 },
    printerState: { state: 'printing', ageS: 240 },
  });
  assert.equal(asked, 1);
  now += MINUTE;
  assert.equal(watch.view().printerState?.state, 'printing');
  assert.equal(asked, 2);
  answer({ state: 'OFFLINE' });
  await settled();
  now += MINUTE; // it did not answer: asked again sooner
  assert.equal(watch.view().printerState?.state, 'no-answer');
  assert.equal(asked, 3);
  answer({ state: 'RUNNING', percent: 20, minutesLeft: 80 });
  await settled();
  now += 60 * MINUTE; // nobody looked for an hour
  assert.equal(asked, 3);
  assert.deepEqual(watch.view(), { printer: null, printerState: { state: 'unknown', ageS: 3600 } });
  assert.equal(asked, 4);
});

test('F-011-T09: a reading that fails says so, and the next one still comes', async () => {
  let now = 0;
  let asked = 0;
  const watch = new PrinterWatch(
    () => (asked++ ? Promise.resolve({ state: 'IDLE' }) : Promise.reject(new Error('invented 192.0.2.7'))),
    () => now,
  );
  watch.view();
  await settled();
  assert.deepEqual(watch.view(), { printer: null, printerState: { state: 'unknown', ageS: 0 } });
  now += 5 * MINUTE;
  watch.view();
  await settled();
  assert.equal(watch.view().printerState?.state, 'ready');
});
