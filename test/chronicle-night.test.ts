import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { readEvaChronicleEntry, type ChronicleDay, type Milestone } from '../src/chronicle.ts';
import {
  DEFAULT_NIGHT_CHRONICLE_MAX_DAYS,
  isInChronicleNightWindow,
  runNightChroniclePass,
} from '../src/chronicle-night.ts';

const dayWith = (day: string, suffix: string): ChronicleDay => {
  const m: Milestone = {
    at: `${day}T10:00:00Z`,
    kind: 'base.enrolled',
    subject: 'Tabgha',
    detail: 'NERV-02',
    source: `registry:${suffix}`,
  };
  return { day, milestones: [m] };
};

test('F-151-T05: night chronicle never runs in owner hours or while another night model run is active', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chronicle-night-'));
  try {
    const store = new Store(join(home, 'nerv.sqlite'));
    const days = [dayWith('2030-01-05', 'a005'), dayWith('2030-01-04', 'a004')];
    let calls = 0;
    const ask = async () => {
      calls++;
      return 'should not run';
    };

    // Owner hours (14:00 UTC when Instrumentality is scheduled at 03:00 UTC) -> nothing written.
    assert.equal(isInChronicleNightWindow(new Date('2030-01-06T14:00:00Z'), 'UTC', { at: '03:00' }), false);
    const daytime = await runNightChroniclePass({
      db: store.db,
      days,
      language: 'en',
      timeZone: 'UTC',
      mode: { at: '03:00' },
      now: new Date('2030-01-06T14:00:00Z'),
      askModel: ask,
    });
    assert.equal(daytime.written.length, 0);
    assert.equal(daytime.skippedReason, 'outside-window');
    assert.equal(calls, 0);

    // Inside night window (03:15 UTC) but Instrumentality or Gauntlet is active -> nothing written.
    assert.equal(isInChronicleNightWindow(new Date('2030-01-06T03:15:00Z'), 'UTC', { at: '03:00' }), true);
    const blocked = await runNightChroniclePass({
      db: store.db,
      days,
      language: 'en',
      timeZone: 'UTC',
      mode: { at: '03:00' },
      now: new Date('2030-01-06T03:15:00Z'),
      otherRunActive: () => true,
      askModel: ask,
    });
    assert.equal(blocked.written.length, 0);
    assert.equal(blocked.skippedReason, 'other-run-active');
    assert.equal(calls, 0);
    store.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-151-T05: night window writes missing past days one at a time via single-model queue, caps per-night count, survives restart and model failure without stopping the next night', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chronicle-night-run-'));
  try {
    const dbPath = join(home, 'nerv.sqlite');
    const store = new Store(dbPath);
    // 5 past days + today (2030-01-06, must not be written yet).
    const days = [
      dayWith('2030-01-06', 'a006'),
      dayWith('2030-01-05', 'a005'),
      dayWith('2030-01-04', 'a004'),
      dayWith('2030-01-03', 'a003'),
      dayWith('2030-01-02', 'a002'),
      dayWith('2030-01-01', 'a001'),
    ];
    assert.equal(DEFAULT_NIGHT_CHRONICLE_MAX_DAYS, 3);

    // Track strict single-model serialization (inFlight never > 1).
    let inFlight = 0;
    let maxInFlight = 0;
    let queuedCalls = 0;
    const enqueueModelCall = async <T>(fn: () => Promise<T>): Promise<T> => {
      queuedCalls++;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        return await fn();
      } finally {
        inFlight--;
      }
    };

    // Night 1 (maxDays=2): writes 2030-01-05 (grounded) and 2030-01-04 (model throws -> template stored).
    let calls = 0;
    const pass1 = await runNightChroniclePass({
      db: store.db,
      days,
      language: 'en',
      timeZone: 'UTC',
      mode: { at: '03:00' },
      now: new Date('2030-01-06T03:20:00Z'),
      maxDays: 2,
      enqueueModelCall,
      retellOptions: { model: 'gemma4:26b' },
      askModel: async (prompt) => {
        calls++;
        if (prompt.includes('2030-01-04')) throw new Error('model overloaded');
        return '2030-01-05. Tabgha answered headquarters [registry:a005]. Noted.';
      },
    });
    assert.equal(maxInFlight, 1, 'one model call at a time through the queue');
    assert.equal(queuedCalls, 2);
    assert.equal(pass1.written.length, 2);
    assert.equal(pass1.written[0]!.day, '2030-01-05');
    assert.equal(pass1.written[0]!.fallback, false);
    assert.equal(pass1.written[0]!.writer, 'gemma4:26b');
    assert.equal(pass1.written[1]!.day, '2030-01-04');
    assert.equal(pass1.written[1]!.fallback, true, 'failure leaves template stored');
    assert.equal(pass1.written[1]!.writer, 'template');
    assert.equal(readEvaChronicleEntry(store.db, '2030-01-06', 'en'), undefined, 'today is not written yet');
    assert.equal(readEvaChronicleEntry(store.db, '2030-01-03', 'en'), undefined, 'capped at maxDays=2');

    // A second pass the same night with only those 2 past days writes nothing.
    const callsBeforeRepeat = calls;
    const repeat = await runNightChroniclePass({
      db: store.db,
      days: days.slice(0, 3), // today + 01-05 + 01-04 (already stored)
      language: 'en',
      timeZone: 'UTC',
      mode: { at: '03:00' },
      now: new Date('2030-01-06T03:45:00Z'),
      askModel: async () => {
        calls++;
        return 'should not be called';
      },
    });
    assert.equal(repeat.written.length, 0);
    assert.equal(calls, callsBeforeRepeat, 'second pass writes nothing for already-stored days');

    // Simulate a restart in the window: reopen DB, run again -> picks up 2030-01-03 without repeating 01-05/01-04.
    store.close();
    const reopened = new Store(dbPath);
    const writtenAfterRestart: string[] = [];
    const passAfterRestart = await runNightChroniclePass({
      db: reopened.db,
      days,
      language: 'en',
      timeZone: 'UTC',
      mode: { at: '03:00' },
      now: new Date('2030-01-06T04:00:00Z'),
      maxDays: 1,
      retellOptions: { model: 'gemma4:26b' },
      askModel: async (prompt) => {
        const match = prompt.match(/2030-01-\d\d/);
        if (match) writtenAfterRestart.push(match[0]);
        return '2030-01-03. Tabgha stood watch [registry:a003]. Filed.';
      },
    });
    assert.deepEqual(writtenAfterRestart, ['2030-01-03'], 'restart neither repeats nor skips a day');
    assert.equal(passAfterRestart.written.length, 1);
    assert.equal(passAfterRestart.written[0]!.day, '2030-01-03');

    // Next night (2030-01-07 03:10 UTC): previous night's failure does not stop writing 2030-01-06.
    const nextNight = await runNightChroniclePass({
      db: reopened.db,
      days,
      language: 'en',
      timeZone: 'UTC',
      mode: { at: '03:00' },
      now: new Date('2030-01-07T03:10:00Z'),
      maxDays: 1,
      retellOptions: { model: 'gemma4:26b' },
      askModel: async () => '2030-01-06. Tabgha kept the line steady [registry:a006]. Noted.',
    });
    assert.equal(nextNight.written.length, 1);
    assert.equal(nextNight.written[0]!.day, '2030-01-06');
    assert.equal(nextNight.written[0]!.fallback, false);
    reopened.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
