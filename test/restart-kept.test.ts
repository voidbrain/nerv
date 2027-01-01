// F-256-T72: what must be there after a restart. The list is src/restart-kept.ts; here one open thing of each kind is
// made, NERV's own processes start and stop on that database, and what is open is compared. Invented content only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inItalian } from '../src/notice-italian.ts';
import { KEPT, lostKept, readKept } from '../src/restart-kept.ts';
import { Runtime } from '../src/runtime.ts';
import { Schedules } from '../src/schedules.ts';
import { SessionPauses } from '../src/session-pauses.ts';
import { Store } from '../src/store.ts';
import { saveOpenTerminal } from '../src/terminal-layout.ts';

const FAR = '2099-01-01T08:00:00.000Z';

/** One open thing of each kind of the list. */
function open(store: Store): void {
  store.add('Water the invented plant', FAR);
  const sortieId = store.ledger.openSortie('owner', 'Invented', 'trusted');
  store.db
    .prepare("INSERT INTO actions(id,sortie_id,tool,args,ballot,created) VALUES('act-1',?,'notes.read','{}','{}',?)")
    .run(sortieId, new Date().toISOString());
  store.db.prepare("INSERT INTO approvals(id,action_id,card,expires) VALUES('ap-1','act-1','{}',?)").run(FAR);
  const queues = store.queues();
  queues.freeze(1, ['alpha:F-001-T01']);
  queues.setControl(1, 'paused');
  queues.grants.setStanding({ queue: 1, runner: 'claude', model: 'default', base: 'NERV-11' }, 'ap-0');
  new Schedules(store.db).add({
    name: 'Morning',
    job: { kind: 'request', request: 'Say good morning' },
    when: { daily: { time: '08:00' } },
    timeZone: 'UTC',
  });
  store.orchestration.createRun({
    sortieId,
    plan: { pieces: [{ id: 'a', goal: 'Do a', dependsOn: [], items: [], domain: 'fpv' }] },
  });
  new SessionPauses(store.db).pause({
    sessionId: 'invented',
    repoPath: '/invented',
    branch: 'main',
    resetAt: Date.parse(FAR),
  });
  saveOpenTerminal(store.db, {
    id: '00000000-0000-4000-8000-000000000001',
    sortieId,
    folder: 'alpha',
    device: 'invented',
    started: new Date().toISOString(),
    mains: {},
    label: 'Alpha',
  });
}

test('F-256-T72: all that is open before a restart is open after it', { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-restart-kept-'));
  try {
    const path = join(root, 'nerv.db');
    const store = new Store(path);
    open(store);
    const before = readKept(store.db);
    store.close();
    for (const { what } of KEPT) assert.equal(before[what]?.length, 1, `${what}: the test opens one`);
    const runtime = new Runtime(path);
    try {
      await runtime.ready();
    } finally {
      await runtime.close();
    }
    const after = new Store(path);
    try {
      assert.deepEqual(readKept(after.db), before);
      assert.deepEqual(lostKept(before, after.db), []);
    } finally {
      after.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('F-256-T72: what is gone is named with its number; what was done, or may be removed, is not', () => {
  const store = new Store(':memory:');
  try {
    open(store);
    const before = readKept(store.db);
    // The owner answered the card and closed the terminal: nothing is lost.
    store.db.exec("UPDATE approvals SET decision='deny'; DELETE FROM terminal_open");
    assert.deepEqual(lostKept(before, store.db), []);
    store.db.exec(
      'DELETE FROM reminder_times; DELETE FROM reminders; DELETE FROM queue_controls; DROP TABLE session_pauses',
    );
    const lost = lostKept(before, store.db);
    assert.deepEqual(lost, [
      'Open before and gone now: 1 reminder.',
      'Open before and gone now: 1 paused queue.',
      'Open before and gone now: 1 paused session.',
    ]);
    for (const { what, one } of KEPT)
      for (const [n, words] of [
        [1, one],
        [2, what],
      ] as const) {
        const said = inItalian(`Open before and gone now: ${n} ${words}.`);
        assert.ok(said.startsWith(`Prima aperti e ora spariti: ${n} `), said);
        assert.doesNotMatch(said, new RegExp(`${words}\\.$`), `${words} has its Italian`);
      }
  } finally {
    store.close();
  }
});
