import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, it } from 'node:test';
import { readScrolls } from '../src/config.ts';
import { NOT_TAKEN_MS, SessionPauses, wakeSession } from '../src/session-pauses.ts';
import { pauseSession, WAKE_AFTER_RESET_MS, type HandoffNote } from '../src/session-pause.ts';
import { runSessionLimitTick } from '../src/session-limit-resume.ts';
import { Store } from '../src/store.ts';
import type { SessionLimit } from '../src/window-hold.ts';

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-pauses-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const MIN = 60_000;
const RESET = Date.parse('2026-01-10T15:00:00.000Z');
const base = { sessionId: 'sess-0001', repoPath: '/work/example', branch: 'main', resetAt: RESET };
const limit = (over: Partial<SessionLimit> = {}): SessionLimit => ({
  provider: 'claude',
  window: 'five-hour',
  say: 'free',
  percent: 10,
  resetsAt: new Date(RESET + 5 * 60 * MIN).toISOString(),
  ageMinutes: 1,
  ...over,
});
const openDb = (file: string) => new DatabaseSync(file);

describe('F-272-T04 a pause is taken once', () => {
  it('lets the first take it and tells the second so', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    assert.equal(pauses.take('sess-0001', 'window-a', RESET).kind, 'taken');
    const second = pauses.take('sess-0001', 'window-b', RESET);
    assert.equal(second.kind, 'conflict');
    assert.match(JSON.stringify(second), /window-a/);
  });

  it('does nothing more, and reports no conflict, for the session that took it already', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    pauses.take('sess-0001', 'window-a', RESET);
    assert.equal(pauses.take('sess-0001', 'window-a', RESET + MIN).kind, 'yours');
  });

  it('holds across a restart of NERV', () => {
    const file = join(tempDir(), 'p.db');
    const first = openDb(file);
    new SessionPauses(first).pause(base, RESET - MIN);
    new SessionPauses(first).take('sess-0001', 'window-a', RESET);
    first.close();
    const again = new SessionPauses(openDb(file));
    assert.equal(again.take('sess-0001', 'window-b', RESET + MIN).kind, 'conflict');
    assert.equal(again.list()[0]!.status, 'taken');
  });

  it('records the same pause twice as one', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    assert.equal(pauses.pause(base, RESET - MIN).existing, true);
    assert.equal(pauses.list().length, 1);
  });

  it('shows the pause with its time of return, and cancelling it ends it', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    assert.equal(pauses.list()[0]!.wakeAt, RESET + WAKE_AFTER_RESET_MS);
    assert.equal(pauses.cancel('sess-0001'), true);
    assert.equal(pauses.list()[0]!.status, 'cancelled');
    assert.equal(pauses.take('sess-0001', 'window-a', RESET).kind, 'none');
  });
});

describe('F-272-T04 the session reads the limits, then takes the pause', () => {
  it('takes it when the limits are under', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    const out = wakeSession(pauses, [limit()], 'sess-0001', 'window-a', RESET + 3 * MIN);
    assert.equal(out.kind, 'taken');
  });

  it('moves the pause to the new reset when still over', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    const newReset = RESET + 60 * MIN;
    const out = wakeSession(
      pauses,
      [limit({ say: 'stop', percent: 95, resetsAt: new Date(newReset).toISOString() })],
      'sess-0001',
      'window-a',
      RESET + 3 * MIN,
    );
    assert.deepEqual(out, { kind: 'moved', wakeAt: newReset + WAKE_AFTER_RESET_MS });
    assert.equal(pauses.list()[0]!.status, 'waiting');
    assert.equal(pauses.list()[0]!.resetAt, newReset);
  });

  it('turns into a weekly pause, with no wake-up, when the week is at its stop', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    const out = wakeSession(
      pauses,
      [limit({ say: 'stop' }), limit({ window: 'week', say: 'stop', percent: 93 })],
      'sess-0001',
      'window-a',
      RESET + 3 * MIN,
    );
    assert.equal(out.kind, 'weekly');
    const [one] = pauses.list();
    assert.equal(one!.status, 'weekly');
    assert.equal(one!.wakeAt, null);
  });

  it('cannot take a weekly pause until the owner has answered', () => {
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause(base, RESET - MIN);
    pauses.makeWeekly('sess-0001');
    assert.equal(pauses.take('sess-0001', 'window-a', RESET).kind, 'weekly');
    assert.equal(pauses.take('sess-0001', 'window-a', RESET, { ownerAnswered: true }).kind, 'taken');
  });

  it('does not go on when NERV does not answer', () => {
    const broken = {
      take() {
        throw new Error('database is locked');
      },
    } as unknown as SessionPauses;
    assert.equal(wakeSession(broken, [limit()], 'sess-0001', 'window-a', RESET).kind, 'unreachable');
  });
});

describe('F-272-T04 one message when nobody took the pause', () => {
  const said: string[] = [];
  const notify = (m: string) => {
    said.push(m);
    return `n${said.length}`;
  };
  const fresh = () => {
    said.length = 0;
    const pauses = new SessionPauses(openDb(':memory:'));
    pauses.pause({ ...base, notePath: '/data/handoffs/sess-0001.json' }, RESET - MIN);
    return pauses;
  };

  it('tells once after 15 minutes of looking with the Mac awake, naming session, folder and note', () => {
    const pauses = fresh();
    for (let t = RESET; t <= RESET + NOT_TAKEN_MS + 5 * MIN; t += MIN) pauses.look(t, notify);
    assert.equal(said.length, 1);
    assert.match(said[0]!, /sess-0001/);
    assert.match(said[0]!, /\/work\/example/);
    assert.match(said[0]!, /close the old window first/i);
    assert.match(said[0]!, /handoffs\/sess-0001\.json/);
  });

  it('says nothing before the 15 minutes', () => {
    const pauses = fresh();
    for (let t = RESET; t < RESET + NOT_TAKEN_MS; t += MIN) pauses.look(t, notify);
    assert.equal(said.length, 0);
  });

  it('starts the count again after a sleep', () => {
    const pauses = fresh();
    for (let t = RESET; t < RESET + 10 * MIN; t += MIN) pauses.look(t, notify);
    // The Mac slept for three hours, and woke at the 13th minute of the new count.
    const woke = RESET + 3 * 60 * MIN;
    for (let t = woke; t < woke + 14 * MIN; t += MIN) pauses.look(t, notify);
    assert.equal(said.length, 0, 'ten awake minutes before and fourteen after are not fifteen in a row');
    for (let t = woke + 14 * MIN; t <= woke + 16 * MIN; t += MIN) pauses.look(t, notify);
    assert.equal(said.length, 1);
  });

  it('says nothing when a window that was busy takes the pause in time', () => {
    const pauses = fresh();
    for (let t = RESET; t < RESET + 12 * MIN; t += MIN) pauses.look(t, notify);
    pauses.take('sess-0001', 'window-a', RESET + 12 * MIN);
    for (let t = RESET + 12 * MIN; t < RESET + 40 * MIN; t += MIN) pauses.look(t, notify);
    assert.equal(said.length, 0);
  });

  it('keeps its count and tells once across a restart of NERV', () => {
    const file = join(tempDir(), 'p.db');
    const first = openDb(file);
    new SessionPauses(first).pause({ ...base, notePath: '/n.json' }, RESET - MIN);
    for (let t = RESET; t < RESET + 8 * MIN; t += MIN) new SessionPauses(first).look(t, notify);
    first.close();
    const again = new SessionPauses(openDb(file));
    for (let t = RESET + 8 * MIN; t < RESET + 30 * MIN; t += MIN) again.look(t, notify);
    assert.equal(said.length, 1);
  });

  it('does not tell for a weekly or a cancelled pause', () => {
    const pauses = fresh();
    pauses.makeWeekly('sess-0001');
    for (let t = RESET; t < RESET + 40 * MIN; t += MIN) pauses.look(t, notify);
    assert.equal(said.length, 0);
  });
});

describe('F-272-T04 the pause meets the store', () => {
  const note: HandoffNote = {
    repo: 'example/repo',
    tasks: ['F-001-T01'],
    coordinatorFolder: '/work/example',
    worktrees: [
      { path: '/w/a', branch: 'coding/a', head: 'abc1234', agent: 'agent-a', stopped: true, uncommitted: false },
    ],
    prs: ['none'],
    running: ['none'],
    checksRun: ['none'],
    checksLeft: ['none'],
    claims: ['none'],
    limits: ['five-hour window at 92%'],
    questions: ['none'],
    next: 'Open the PR',
  };

  it('is looked at by the serve pass, which tells the owner once and starts nothing', async () => {
    const home = tempDir();
    const store = new Store(join(home, 'nerv.db'), readScrolls(home), { home });
    try {
      store.sessionLimits.pauses.pause({ ...base, notePath: '/n.json' }, RESET - MIN);
      const said: string[] = [];
      for (let t = RESET; t <= RESET + 20 * MIN; t += MIN)
        await runSessionLimitTick(store.sessionLimits, store.resumeIntents, {
          owner: 'serve:test',
          now: t,
          notify: (message) => {
            said.push(message);
            return `n${said.length}`;
          },
        });
      assert.equal(said.length, 1);
      assert.match(said[0]!, /sess-0001/);
      assert.equal(store.sessionLimits.list().length, 0);
    } finally {
      store.close();
    }
  });

  it('keeps the pause for the window to take, and queues no resume that NERV would start', () => {
    const home = tempDir();
    const store = new Store(join(home, 'nerv.db'), readScrolls(home), { home });
    try {
      const out = pauseSession({
        home,
        sessionPauses: store.sessionLimits.pauses,
        limits: [limit({ say: 'stop', percent: 92, resetsAt: new Date(RESET).toISOString() })],
        note,
        ...base,
        now: RESET - MIN,
      });
      assert.equal(out.wakeAt, RESET + WAKE_AFTER_RESET_MS);
      assert.equal(store.sessionLimits.list().length, 0, 'NERV starts nothing');
      assert.equal(store.sessionLimits.pauses.list().length, 1);
      assert.equal(store.sessionLimits.pauses.list()[0]!.notePath, out.notePath);
    } finally {
      store.close();
    }
  });
});
