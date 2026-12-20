import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { PrPoller, PrThreads, prLabel, type PrSnapshot } from '../src/pr-threads.ts';
import { Store } from '../src/store.ts';

// F-173-T03 (docs/decisions/threads.md, section 3): each PR NERV opens or watches has a thread; one poller inside NERV
// appends a state event only on a change, and a wait wakes on the event instead of polling GitHub itself.
const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const openStore = () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-pr-threads-'));
  dirs.push(root);
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  return store;
};

const snap = (over: Partial<PrSnapshot> = {}): PrSnapshot => ({
  state: 'OPEN',
  mergeable: 'MERGEABLE',
  reviewDecision: '',
  statusCheckRollup: [{ conclusion: '', status: 'IN_PROGRESS' }],
  ...over,
});

describe('F-173-T03 PR threads with state events', () => {
  it('labels a PR from its checks, review and merge state', () => {
    assert.equal(prLabel(snap()), 'checks pending');
    assert.equal(
      prLabel(snap({ statusCheckRollup: [{ conclusion: 'FAILURE', status: 'COMPLETED' }] })),
      'checks failed',
    );
    const green = { statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }] };
    assert.equal(prLabel(snap(green)), 'checks passed');
    assert.equal(prLabel(snap({ ...green, reviewDecision: 'APPROVED' })), 'approved');
    assert.equal(prLabel(snap({ ...green, reviewDecision: 'CHANGES_REQUESTED' })), 'changes requested');
    assert.equal(prLabel(snap({ mergeable: 'CONFLICTING' })), 'conflict');
    assert.equal(prLabel(snap({ state: 'MERGED' })), 'merged');
    assert.equal(prLabel(snap({ state: 'CLOSED' })), 'closed');
  });

  it('one poller appends an event only on a change, sets the root labels, and wakes a wait', async () => {
    const store = openStore();
    const threads = new PrThreads(store.db);
    const subject = threads.watch('https://github.com/example/sample/pull/7');
    assert.equal(subject, 'example/sample#7');
    assert.equal(threads.watch('https://github.com/example/sample/pull/7'), subject, 'one thread per PR');
    assert.throws(() => threads.watch('not a PR'), /pull request URL/);

    let now = snap();
    const calls: string[][] = [];
    const poller = new PrPoller(threads, (args) => {
      calls.push(args);
      return JSON.stringify(now);
    });
    const merged = threads.waitFor(subject, ['merged']);
    await poller.tick();
    await poller.tick();
    assert.deepEqual(
      threads.events(subject).map((e) => e.body),
      ['checks pending'],
      'a poll that finds nothing new writes nothing',
    );
    assert.deepEqual(calls[0], [
      'pr',
      'view',
      '7',
      '--repo',
      'example/sample',
      '--json',
      'state,mergeable,reviewDecision,statusCheckRollup',
    ]);
    now = snap({ state: 'MERGED', statusCheckRollup: [{ conclusion: 'SUCCESS', status: 'COMPLETED' }] });
    await poller.tick();
    assert.equal(await merged, 'merged');
    assert.deepEqual(threads.labels(subject), { state: 'merged', checks: 'passing', review: 'none' });
    // A merged PR is no longer polled.
    await poller.tick();
    assert.equal(calls.length, 3);
    // A wait on a state already reached answers at once.
    assert.equal(await threads.waitFor(subject, ['merged']), 'merged');
  });

  it('polls every 60 s while a job waits on a PR, every 10 minutes otherwise', () => {
    const store = openStore();
    const threads = new PrThreads(store.db);
    const poller = new PrPoller(threads, () => JSON.stringify(snap()));
    assert.equal(poller.nextDelayMs(), 600_000);
    const subject = threads.watch('https://github.com/example/sample/pull/8');
    void threads.waitFor(subject, ['approved']);
    assert.equal(poller.nextDelayMs(), 60_000);
  });

  it('a PR NERV opens through coding.push_pr gets its thread', () => {
    const store = openStore();
    store.watchPr('https://github.com/example/sample/pull/9');
    assert.deepEqual(new PrThreads(store.db).open(), ['example/sample#9']);
  });

  it('keeps the review class set when the PR opened, once (F-241-T01)', () => {
    const threads = new PrThreads(openStore().db);
    const subject = threads.watch('https://github.com/example/sample/pull/10', 'design');
    threads.watch('https://github.com/example/sample/pull/10', 'none');
    assert.equal(threads.reviewClass(subject), 'design');
    assert.equal(threads.reviewClass('example/sample#11'), undefined);
  });
});

// B-438-T02: a PR NERV opened but could not name in its step's record is kept, and the one PR poller tries the naming
// again on its next tick (every 60 s while one waits) until it is named or the tries run out, which it says.
describe('B-438-T02 the PR poller retries naming a PR NERV could not name', () => {
  const naming = {
    worktreePath: '/invalid/job',
    repoPath: '/invalid/repo',
    baseBranch: 'main',
    branch: 'coding/b-900-t01-0123abcd',
    remote: 'origin',
    head: 'a'.repeat(40),
    prUrl: 'https://github.com/example/sample/pull/61',
  };
  const gh = () => JSON.stringify(snap());

  it('retries on the next tick and stops once the PR is named', async () => {
    const threads = new PrThreads(openStore().db);
    const subject = threads.watch(naming.prUrl);
    threads.notNamed(subject, naming, 'SSL_ERROR_SYSCALL');
    assert.deepEqual(
      threads.unnamed().map((n) => [n.subject, n.naming, n.error]),
      [[subject, naming, 'SSL_ERROR_SYSCALL']],
    );
    let tries = 0;
    const notes: string[] = [];
    const poller = new PrPoller(threads, gh, {
      name: () => {
        tries++;
        if (tries === 1) throw new Error('Connection reset by peer');
      },
      notify: (m) => notes.push(m),
      attempts: 3,
    });
    assert.equal(poller.nextDelayMs(), 60_000, 'a waiting naming polls every minute');
    await poller.tick();
    assert.equal(threads.unnamed()[0]?.error, 'Connection reset by peer');
    await poller.tick();
    assert.equal(tries, 2);
    assert.deepEqual(threads.unnamed(), []);
    assert.equal(poller.nextDelayMs(), 600_000);
    assert.ok(
      notes.some((m) => /#61/.test(m) && /named/.test(m)),
      notes.join('\n'),
    );
  });

  it('gives up after its tries and says so; a closed PR is not retried', async () => {
    const threads = new PrThreads(openStore().db);
    const subject = threads.watch(naming.prUrl);
    threads.notNamed(subject, naming, 'SSL_ERROR_SYSCALL');
    const notes: string[] = [];
    let tries = 0;
    const poller = new PrPoller(threads, gh, {
      name: () => {
        tries++;
        throw new Error('still down');
      },
      notify: (m) => notes.push(m),
      attempts: 2,
    });
    await poller.tick();
    await poller.tick();
    await poller.tick();
    assert.equal(tries, 2);
    assert.deepEqual(threads.unnamed(), []);
    assert.ok(
      notes.some((m) => /#61/.test(m) && /still down/.test(m) && /by hand/.test(m)),
      notes.join('\n'),
    );

    const closed = threads.watch('https://github.com/example/sample/pull/62');
    threads.notNamed(closed, { ...naming, prUrl: 'https://github.com/example/sample/pull/62' }, 'x');
    threads.record(closed, snap({ state: 'CLOSED' }));
    assert.deepEqual(threads.unnamed(), []);
  });
});
