import assert from 'node:assert/strict';
import test from 'node:test';
import { PrintEndWatch, printEndText } from '../src/printer-end.ts';
import { slicedPlateGrams } from '../src/printer-record.ts';
import type { PrinterReading } from '../src/printer-status.ts';

const MIN = 60_000;

/** A fake A1: each look gives the next reading (an Error is a printer that does not answer). */
function watch(readings: (PrinterReading | Error)[], language: 'it' | 'en' = 'en') {
  const told: string[] = [];
  const main = { here: true };
  let clock = 0;
  const queue = [...readings];
  const w = new PrintEndWatch({
    read: async () => {
      const next = queue.shift()!;
      if (next instanceof Error) throw next;
      return next;
    },
    notify: (text) => told.push(text),
    language: () => language,
    now: () => clock,
    tells: async () => main.here,
  });
  return {
    told,
    main,
    /** The readings not asked for yet. */
    left: () => queue.length,
    /** Looks once, `afterMin` minutes after the last look. */
    async look(afterMin: number) {
      clock += afterMin * MIN;
      await w.tick();
    },
  };
}

test('a print seen from its start and then finished is told once, with its time against the estimate', async () => {
  const w = watch([
    { state: 'RUNNING', percent: 1, minutesLeft: 99 },
    { state: 'RUNNING', percent: 50, minutesLeft: 50 },
    { state: 'FINISH', percent: 100, minutesLeft: 0 },
    { state: 'FINISH', percent: 100, minutesLeft: 0 },
  ]);
  await w.look(5);
  await w.look(50);
  assert.deepEqual(w.told, []);
  await w.look(50);
  assert.deepEqual(w.told, ['The print is finished. Took about 101 min, estimated 100.']);
  await w.look(5);
  assert.equal(w.told.length, 1);
});

test('a print that fails with an error of its own is told as failed, in Italian too', async () => {
  const w = watch(
    [
      { state: 'RUNNING', percent: 2, minutesLeft: 49 },
      { state: 'FAILED', percent: 30, faults: ['0300-4001'] },
    ],
    'it',
  );
  await w.look(1);
  await w.look(15);
  assert.deepEqual(w.told, ['La stampa è fallita. Durata circa 16 min, stimati 50.']);
});

test('a print cancelled at the printer is told as stopped, not failed', async () => {
  const w = watch([
    { state: 'RUNNING', percent: 10, minutesLeft: 60 },
    { state: 'FAILED', percent: 12, faults: ['0300-400C'] },
  ]);
  await w.look(1);
  await w.look(5);
  assert.match(w.told[0]!, /^The print was stopped\./);
});

test('a print seen only in the middle says no time, and one never seen running says nothing', async () => {
  const w = watch([{ state: 'RUNNING', percent: 60, minutesLeft: 20 }, { state: 'FINISH' }, { state: 'FINISH' }]);
  await w.look(1);
  await w.look(20);
  assert.deepEqual(w.told, ['The print is finished.']);
  await w.look(5);
  assert.equal(w.told.length, 1);
});

test('a printer that does not answer neither ends nor loses the print being watched', async () => {
  const w = watch([
    { state: 'RUNNING', percent: 1, minutesLeft: 10 },
    new Error('connection'),
    { state: 'OFFLINE' },
    { state: 'FINISH' },
  ]);
  await w.look(5);
  await w.look(5);
  await w.look(5);
  await w.look(5);
  assert.deepEqual(w.told, ['The print is finished. Took about 15 min, estimated 10.']);
});

test('the printer is asked every five minutes at most, also while a print runs', async () => {
  const w = watch([{ state: 'IDLE' }, { state: 'RUNNING', percent: 1, minutesLeft: 10 }, { state: 'FINISH' }]);
  await w.look(0);
  await w.look(4);
  assert.equal(w.left(), 2, 'too soon');
  await w.look(1);
  await w.look(4);
  assert.equal(w.left(), 1, 'too soon, with a print running');
  await w.look(1);
  assert.equal(w.told.length, 1);
});

test('a base that is not the main one neither asks the printer nor tells, so an end is told once', async () => {
  const w = watch([{ state: 'RUNNING', percent: 60, minutesLeft: 20 }, { state: 'FINISH' }]);
  w.main.here = false;
  await w.look(5);
  assert.equal(w.left(), 2);
  w.main.here = true;
  await w.look(5);
  await w.look(5);
  assert.deepEqual(w.told, ['The print is finished.']);
});

test('a print that began between two looks has a time of its own, not the one before it', async () => {
  const w = watch([
    { state: 'RUNNING', percent: 1, minutesLeft: 99 },
    { state: 'RUNNING', percent: 95, minutesLeft: 5 },
    { state: 'RUNNING', percent: 0, minutesLeft: 20 },
    { state: 'FINISH' },
  ]);
  await w.look(5);
  await w.look(95);
  await w.look(8);
  await w.look(20);
  assert.deepEqual(w.told, ['The print is finished. Took about 20 min, estimated 20.']);
});

test('the grams of the slice are told for the print NERV started, and not for another that began at the printer', async () => {
  const told: string[] = [];
  let clock = 0;
  const queue: PrinterReading[] = [
    { state: 'RUNNING', percent: 1, minutesLeft: 99 },
    { state: 'FINISH' },
    { state: 'RUNNING', percent: 1, minutesLeft: 99 },
    { state: 'FINISH' },
  ];
  const w = new PrintEndWatch({
    read: async () => queue.shift()!,
    notify: (text) => told.push(text),
    language: () => 'en',
    now: () => clock,
    started: () => ({ at: 0, grams: 12.5 }),
  });
  for (const after of [0, 100, 600, 100]) {
    clock += after * MIN;
    await w.tick();
  }
  assert.deepEqual(told, [
    'The print is finished. Took about 101 min, estimated 100. Slice estimate: 12.5 g.',
    'The print is finished. Took about 101 min, estimated 100.',
  ]);
});

test('a print seen running before a restart is told when it ended meanwhile, without a time', async () => {
  const told: string[] = [];
  const kept: unknown[] = [];
  const w = new PrintEndWatch({
    read: async () => ({ state: 'FINISH' }),
    notify: (text) => told.push(text),
    language: () => 'it',
    restore: () => ({ at: 0, percent: 40, estimateMin: 100, grams: 8 }),
    remember: (seen) => kept.push(seen),
  });
  await w.tick();
  assert.deepEqual(told, ['La stampa è finita. Stima del file: 8 g.']);
  assert.deepEqual(kept, [undefined]);
});

test('a restored print still running keeps its time', async () => {
  const told: string[] = [];
  let clock = 60 * MIN;
  const queue: PrinterReading[] = [{ state: 'RUNNING', percent: 60, minutesLeft: 40 }, { state: 'FINISH' }];
  const w = new PrintEndWatch({
    read: async () => queue.shift()!,
    notify: (text) => told.push(text),
    language: () => 'en',
    now: () => clock,
    restore: () => ({ at: 0, percent: 40, estimateMin: 100 }),
  });
  await w.tick();
  clock += 40 * MIN;
  await w.tick();
  assert.deepEqual(told, ['The print is finished. Took about 100 min, estimated 100.']);
});

test('the grams of a sliced plate are those of its filaments, and none when it says none', () => {
  assert.equal(
    slicedPlateGrams('<filament id="1" type="PLA" used_m="4.1" used_g="12.34"/><filament id="2" used_g="1"/>'),
    13.34,
  );
  assert.equal(slicedPlateGrams('<filament id="1" type="PLA"/>'), undefined);
  assert.equal(slicedPlateGrams(undefined), undefined);
});

test('the notice has its Italian and English words', () => {
  assert.equal(printEndText({ end: 'finished' }, 'it'), 'La stampa è finita.');
  assert.equal(printEndText({ end: 'stopped', tookMin: 3 }, 'en'), 'The print was stopped. Took about 3 min.');
});
