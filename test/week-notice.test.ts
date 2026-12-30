// F-272-T05: at 80% of a subscription's weekly window the owner is told once, with the reset day. Invented readings in a
// throwaway database; no provider is asked.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { AllowanceBucket, AllowanceSnapshot } from '../src/usage-allowance.ts';
import { WeekNotices } from '../src/window-hold.ts';

const DAY = 86_400_000;
// A Tuesday.
const NOW = Date.parse('2030-01-08T09:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const week = (usedPercent: number, resetsAt: string | null): AllowanceBucket => ({
  bucket: 'seven_day',
  usedPercent,
  windowMinutes: 10_080,
  resetsAt,
});
const reading = (buckets: AllowanceBucket[], provider = 'claude', observedAt = iso(NOW)): AllowanceSnapshot => ({
  provider,
  observedAt,
  buckets,
});

describe('F-272-T05 the weekly notice', () => {
  let dir: string;
  let file: string;
  let db: DatabaseSync;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'week-notice-'));
    file = join(dir, 'nerv.db');
    db = new DatabaseSync(file);
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const reset = iso(NOW + 4 * DAY); // a Saturday

  it('says the share, the reset day and what happens at 90%, once per subscription and week', () => {
    const notices = new WeekNotices(db);
    const due = notices.due([reading([week(82.4, reset)])], NOW, 'en', 'UTC');
    assert.equal(due.length, 1);
    assert.match(due[0]!.message, /Claude/);
    assert.match(due[0]!.message, /82%/);
    assert.match(due[0]!.message, /Saturday/);
    assert.match(due[0]!.message, /90%/);
    assert.deepEqual(notices.due([reading([week(85, reset)])], NOW + DAY / 2, 'en', 'UTC'), []);
  });

  it('says nothing more after a restart', () => {
    new WeekNotices(db).due([reading([week(81, reset)])], NOW, 'en', 'UTC');
    db.close();
    db = new DatabaseSync(file);
    assert.deepEqual(new WeekNotices(db).due([reading([week(88, reset)])], NOW + DAY, 'en', 'UTC'), []);
  });

  it('a reset at midnight that two readings put a moment apart is one week', () => {
    const notices = new WeekNotices(db);
    const said = (at: string) => notices.due([reading([week(81, at)])], NOW, 'en', 'UTC').length;
    assert.deepEqual([said('2030-01-11T23:59:59.700Z'), said('2030-01-12T00:00:00.200Z')], [1, 0]);
  });

  // F-272-T11: the queues stop at 90% of the week too.
  it('says what happens at 90%: no queue starts a job, a running one finishes, Go on anyway lifts it', () => {
    const [en] = new WeekNotices(db).due([reading([week(82, reset)])], NOW, 'en', 'UTC');
    assert.match(en!.message, /At 90% no queue starts a new job on it until it renews; a running job finishes\./);
    assert.match(en!.message, /go on anyway/);
    assert.doesNotMatch(en!.message, /queues keep running/);
  });

  it('tells each subscription on its own', () => {
    const due = new WeekNotices(db).due(
      [reading([week(80, reset)]), reading([week(90, reset)], 'codex'), reading([week(79.9, reset)], 'antigravity')],
      NOW,
      'en',
      'UTC',
    );
    assert.equal(due.length, 2);
    assert.match(due[1]!.message, /Codex/);
  });

  it('says it in Italian', () => {
    const [notice] = new WeekNotices(db).due([reading([week(83, reset)])], NOW, 'it', 'UTC');
    assert.match(notice!.message, /sabato/);
    assert.match(notice!.message, /settimanale/);
    assert.match(notice!.message, /83%/);
  });

  it('a week that renews and fills again is told again', () => {
    const notices = new WeekNotices(db);
    assert.equal(notices.due([reading([week(85, reset)])], NOW, 'en', 'UTC').length, 1);
    const later = NOW + 8 * DAY;
    const next = iso(later + 4 * DAY);
    assert.deepEqual(notices.due([reading([week(10, next)], 'claude', iso(later))], later, 'en', 'UTC'), []);
    assert.equal(
      notices.due([reading([week(81, next)], 'claude', iso(later + DAY))], later + DAY, 'en', 'UTC').length,
      1,
    );
  });

  it('an unknown reading tells nothing, and a notice the inbox did not take is said again', () => {
    const notices = new WeekNotices(db);
    assert.deepEqual(notices.due([], NOW, 'en', 'UTC'), []);
    assert.deepEqual(notices.due([reading([week(95, reset)], 'claude', iso(NOW - 3 * DAY))], NOW, 'en', 'UTC'), []);
    assert.deepEqual(notices.due([reading([week(95, reset)], 'claude', iso(NOW + DAY))], NOW, 'en', 'UTC'), []);
    assert.deepEqual(notices.due([reading([session95()])], NOW, 'en', 'UTC'), []);
    const [notice] = notices.due([reading([week(95, reset)])], NOW, 'en', 'UTC');
    notices.unsay(notice!.key);
    assert.equal(notices.due([reading([week(95, reset)])], NOW, 'en', 'UTC').length, 1);
  });
});

const session95 = (): AllowanceBucket => ({
  bucket: 'five_hour',
  usedPercent: 95,
  windowMinutes: 300,
  resetsAt: iso(NOW + 3_600_000),
});
