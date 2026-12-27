import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { readScrolls } from '../src/config.ts';
import { noteProblems, pauseSession, WAKE_AFTER_RESET_MS, type HandoffNote } from '../src/session-pause.ts';
import type { SessionLimit } from '../src/window-hold.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-pause-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const RESET = '2026-01-10T15:00:00.000Z';
const NOW = Date.parse('2026-01-10T14:00:00Z');
const limit = (over: Partial<SessionLimit> = {}): SessionLimit => ({
  provider: 'claude',
  window: 'five-hour',
  say: 'stop',
  percent: 92,
  resetsAt: RESET,
  ageMinutes: 1,
  ...over,
});
const note = (over: Partial<HandoffNote> = {}): HandoffNote => ({
  repo: 'example/repo',
  tasks: ['F-001-T01'],
  coordinatorFolder: '/work/example',
  worktrees: [
    {
      path: '/work/example.worktrees/job-a',
      branch: 'coding/a',
      head: 'abc1234',
      agent: 'agent-a',
      stopped: true,
      uncommitted: false,
    },
  ],
  prs: ['none'],
  running: ['none'],
  checksRun: ['npm test: passed'],
  checksLeft: ['npm run check:fast'],
  claims: ['none'],
  limits: ['five-hour window at 92%'],
  questions: ['none'],
  next: 'Open the PR once checks pass',
  ...over,
});
const open = (home: string) => new Store(join(home, 'nerv.db'), readScrolls(home), { home });
const input = (home: string, store: Store, over: Record<string, unknown> = {}) => ({
  home,
  sessionPauses: store.sessionLimits.pauses,
  limits: [limit()],
  note: note(),
  sessionId: 'sess-0001',
  repoPath: '/work/example',
  branch: 'main',
  now: NOW,
  ...over,
});

describe('F-272-T03 pause at the five-hour limit', () => {
  it('takes the reset from the reading and wakes three minutes after it', () => {
    const home = tempDir();
    const store = open(home);
    try {
      const out = pauseSession(input(home, store));
      assert.equal(out.pause.resetAt, Date.parse(RESET));
      assert.equal(out.wakeAt, Date.parse(RESET) + WAKE_AFTER_RESET_MS);
      assert.equal(WAKE_AFTER_RESET_MS, 180_000);
    } finally {
      store.close();
    }
  });

  it('records the same pause twice as one', () => {
    const home = tempDir();
    const store = open(home);
    try {
      pauseSession(input(home, store));
      const again = pauseSession(input(home, store));
      assert.equal(again.existing, true);
      assert.equal(store.sessionLimits.pauses.list().length, 1);
    } finally {
      store.close();
    }
  });

  it('refuses a note that holds a secret as people write one', () => {
    for (const said of ['The router password is Zebra-7731', 'la password è zebra', 'PIN 482913'])
      assert.match(noteProblems(note({ limits: [said] })).join(' '), /looks like a secret/, said);
    for (const said of [
      'The password page is broken',
      'token: how many are left?',
      'lease 4f1c2d3e-0000-4000-8000-0123456789ab',
    ])
      assert.deepEqual(noteProblems(note({ limits: [said] })), [], said);
  });

  it('refuses without a reading to take the reset from', () => {
    const home = tempDir();
    const store = open(home);
    try {
      assert.throws(
        () => pauseSession(input(home, store, { limits: [limit({ say: 'unknown', resetsAt: null })] })),
        /reading/,
      );
    } finally {
      store.close();
    }
  });

  it('keeps the note in NERV data, private, one note, and not in the repository', () => {
    const home = tempDir();
    const store = open(home);
    try {
      const out = pauseSession(input(home, store));
      assert.ok(out.notePath.startsWith(home));
      assert.ok(existsSync(out.notePath));
      // Windows keeps no POSIX modes: there the user's own folder guards it.
      if (process.platform !== 'win32') {
        assert.equal(statSync(out.notePath).mode & 0o077, 0);
        chmodSync(out.notePath, 0o644);
        pauseSession(input(home, store));
        assert.equal(statSync(out.notePath).mode & 0o777, 0o600, 'a note that was there is closed again');
      }
      assert.match(readFileSync(out.notePath, 'utf8'), /job-a/);
    } finally {
      store.close();
    }
  });

  it('refuses a note with a part missing, naming the part', () => {
    const home = tempDir();
    const store = open(home);
    try {
      assert.throws(() => pauseSession(input(home, store, { note: note({ next: '' }) })), /next/);
      assert.throws(() => pauseSession(input(home, store, { note: note({ checksLeft: [] }) })), /checksLeft/);
      assert.throws(() => pauseSession(input(home, store, { note: note({ worktrees: [] }) })), /worktrees/);
    } finally {
      store.close();
    }
  });

  it('refuses a note that names uncommitted work', () => {
    const home = tempDir();
    const store = open(home);
    try {
      const worktrees = [{ ...note().worktrees[0]!, uncommitted: true }];
      assert.throws(() => pauseSession(input(home, store, { note: note({ worktrees }) })), /uncommitted/);
    } finally {
      store.close();
    }
  });

  it('refuses while an agent in the note has not stopped', () => {
    const home = tempDir();
    const store = open(home);
    try {
      const worktrees = [{ ...note().worktrees[0]!, stopped: false }];
      assert.throws(() => pauseSession(input(home, store, { note: note({ worktrees }) })), /agent-a.*not stopped/);
      assert.equal(store.sessionLimits.pauses.list().length, 0);
    } finally {
      store.close();
    }
  });

  it('refuses a note that holds a secret', () => {
    const home = tempDir();
    const store = open(home);
    try {
      for (const secret of ['ghp_' + 'a'.repeat(36), 'github_pat_' + 'b'.repeat(30), 'API_KEY=' + 'c'.repeat(12)])
        assert.throws(() => pauseSession(input(home, store, { note: note({ next: `use ${secret}` }) })), /secret/);
    } finally {
      store.close();
    }
  });

  it('F-272-T04: refuses a session, folder or branch it cannot keep, before anything is written', () => {
    const home = tempDir();
    const store = open(home);
    writeFileSync(join(home, 'config.json'), '{"kept":true}');
    try {
      for (const sessionId of ['../config', 'a/b', 'a\\b', '..', '', 'ab', 'x'.repeat(129)])
        assert.throws(() => pauseSession(input(home, store, { sessionId })), /Invalid session ID/, sessionId);
      assert.throws(() => pauseSession(input(home, store, { repoPath: 'work/example' })), /absolute/);
      for (const branch of ['', '  ', 'b'.repeat(256)])
        assert.throws(() => pauseSession(input(home, store, { branch })), /branch name/);
      assert.throws(
        () => pauseSession(input(home, store, { repoPath: '/work/example.worktrees/job-a' })),
        /Not paused: the folder is a coding job’s worktree/,
      );
      assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), '{"kept":true}');
      assert.equal(existsSync(join(home, 'handoffs')), false);
      assert.equal(store.sessionLimits.pauses.list().length, 0);
    } finally {
      store.close();
    }
  });
});
