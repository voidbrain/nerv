// F-256-T18: an update of NERV that gives up says what it waited for, and after three nights without one the owner hears
// it once, as important. Invented data and a fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrReviews } from '../src/pr-reviews.ts';
import { drainForUpdate } from '../src/update-drain.ts';
import { nightsWithout } from '../src/update-postponed.ts';
import { AutoUpdateScheduler } from '../src/update-scheduler.ts';
import { reportUpdaterResult, writeUpdaterResult } from '../src/updater-result.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const inHome = async (work: (home: string) => Promise<void> | void) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-postponed-'));
  try {
    await work(home);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
};

test('F-256-T18: an update that gives up names the lander or the review it waited for, in both languages', () =>
  inHome(async (home) => {
    const open = () => new DatabaseSync(join(home, 'n.db'));
    const db = open();
    const reviews = new PrReviews(db);
    let now = Date.now();
    const { id } = reviews.ask(
      { repo: 'alpha', pr: 1, head: A, base: 'main', class: 'design', builders: [] },
      new Date(now),
    );
    reviews.begins(id, { reader: 'r', model: 'm', why: 'w' }, new Date(now));
    const drained = await drainForUpdate({
      open,
      now: () => new Date(now),
      sleep: async () => void (now += 1_200_000),
    });
    db.close();
    assert.ok(!drained.ok);
    assert.equal(
      drained.reasons[0],
      'Still at work after the longest wait: the review of alpha#1. An update never stops running work, so it gives up.',
    );
    writeUpdaterResult(home, { outcome: 'refused', channel: 'main', revision: B, ...drained });
    const sent: string[] = [];
    await reportUpdaterResult(home, (m) => void sent.push(m), 'it', 'UTC');
    assert.match(sent[0]!, /Ancora al lavoro dopo l’attesa più lunga: la revisione di alpha#1\. .*rinuncia\./);
  }));

test('F-256-T18: three nights without the update are told once, whichever part said so; an update that works ends it', () =>
  inHome(async (home) => {
    const at = (day: number) => new Date(`2030-03-${String(day).padStart(2, '0')}T04:00:00Z`);
    const night = (day: number, reasons = ['invented.']) =>
      nightsWithout(home, { outcome: 'refused', reasons, now: at(day), timeZone: 'UTC', language: 'en' });
    assert.deepEqual([night(1), night(1), night(2)], [null, null, null], 'the same night counts once');
    assert.match(night(3, ['Still at work.'])!, /^NERV has not been updated for 3 nights: Still at work\./);
    assert.equal(night(4), null, 'once');
    nightsWithout(home, { outcome: 'completed', reasons: [], now: at(5), timeZone: 'UTC', language: 'en' });
    assert.deepEqual([night(6), night(7)], [null, null]);
    assert.ok(night(8));
  }));

test('F-256-T18: three nights are three in a row; one with no refusal, or with no try, begins the count again', () =>
  inHome((home) => {
    const night = (date: string, outcome = 'refused') =>
      nightsWithout(home, {
        outcome,
        reasons: ['invented.'],
        now: new Date(`2030-${date}T04:00:00Z`),
        timeZone: 'UTC',
        language: 'en',
      });
    const said = [night('01-01'), night('01-02'), night('01-10'), night('01-20'), night('01-21')];
    assert.deepEqual(said, [null, null, null, null, null]);
    assert.match(night('01-22')!, /for 3 nights/);
    // Told once for each such row, across the end of a month too.
    assert.deepEqual([night('01-30'), night('01-31')], [null, null]);
    assert.match(night('02-01')!, /for 3 nights/);
  }));

test('F-256-T18: the outside updater and the schedule both count their nights', () =>
  inHome(async (home) => {
    const told: { message: string; level: string }[] = [];
    const day = (n: number, time: string) => new Date(`2030-03-0${n}T${time}:00Z`);
    nightsWithout(home, { outcome: 'refused', reasons: ['x'], now: day(1, '03:00'), timeZone: 'UTC', language: 'en' });
    nightsWithout(home, { outcome: 'refused', reasons: ['x'], now: day(2, '03:00'), timeZone: 'UTC', language: 'en' });
    const scheduler = new AutoUpdateScheduler({
      readPolicy: () => ({ enabled: true, channels: ['main'], targets: ['NERV-01'] }),
      check: async () =>
        ({
          status: 'update-available',
          channel: 'main',
          installedRevision: A,
          availableRevision: B,
        }) as never,
      evaluate: async () => ({ outcome: 'refused', enabled: true, reasons: ['Work runs.'], recovery: [] }) as never,
      notify: (message, { level }) => void told.push({ message, level }),
      settings: () => ({ timeZone: 'UTC', language: 'en', target: 'NERV-01' }),
      newestGreen: async () => ({ revision: B }),
      nights: (o) => nightsWithout(home, { ...o, timeZone: 'UTC', language: 'en' }),
    });
    await scheduler.tick(day(2, '20:00'));
    await scheduler.tick(day(3, '03:00'));
    assert.deepEqual(
      told.filter((t) => /3 nights/.test(t.message)).map((t) => t.level),
      ['important'],
    );
    nightsWithout(home, { outcome: 'completed', reasons: [], now: day(3, '04:00'), timeZone: 'UTC', language: 'en' });
    const sent: { m: string; level: string }[] = [];
    for (let i = 0; i < 3; i++) {
      writeUpdaterResult(home, { outcome: 'refused', channel: 'main', revision: B, reasons: ['x.'], recovery: [] });
      await reportUpdaterResult(home, (m, level) => void sent.push({ m, level }), 'it', 'UTC', day(4 + i, '03:00'));
    }
    assert.deepEqual(
      sent.filter((s) => /3 notti/.test(s.m)).map((s) => s.level),
      ['important'],
    );
  }));
