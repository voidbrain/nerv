// F-174-T07: GET /api/queues/agents joins each queue's health with the coding job it runs, for the agents panel: the
// runner and model, the step, since when, and the last thing the agent said. Over the real server; invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { CodingJobSummary } from '../src/coding-job-output.ts';
import type { JobAction, JobEventKind } from '../src/job-events.ts';
import { LastLines } from '../src/last-lines.ts';
import { queueAgents } from '../src/queue-agents.ts';
import { queueHealth, type QueueIdleStatus } from '../src/queue-idle.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const STARTED = '2030-01-01T10:00:00.000Z';
const job = (over: Partial<CodingJobSummary> = {}): CodingJobSummary => ({
  jobId: 'job-1',
  worktreeJob: 'job-1',
  repoId: 'alpha',
  agent: 'claude',
  model: 'opus',
  stepId: 'F-001-T01',
  started: STARTED,
  state: 'running',
  ...over,
});
const action = (seq: number, kind: JobEventKind, title: string): JobAction => ({
  seq,
  kind,
  title,
  start: STARTED,
  foldKey: kind,
});
const status = (queue: number, over: Partial<QueueIdleStatus> = {}): QueueIdleStatus => ({
  queue,
  control: null,
  batch: 1,
  job: null,
  wait: null,
  causes: [],
  ...over,
});
const running = { step: 'alpha:F-001-T01', jobId: 'job-1', runner: 'claude' };

describe('F-174-T07 the agent of each queue', () => {
  it('a working queue names its job; its model and start come from the job list, the rest from its settings', () => {
    const health = queueHealth([status(1, { job: running }), status(2)], new Map(), new Date(STARTED), 'en');
    assert.deepEqual(health[0]!.job, running);
    const terms = (queue: number) => ({ runner: queue === 2 ? 'codex' : 'agy', model: 'default' });
    assert.deepEqual(queueAgents(health, [job()], terms), [
      { queue: 1, runner: 'claude', model: 'opus', step: 'alpha:F-001-T01', jobId: 'job-1', started: STARTED },
      { queue: 2, runner: 'codex', model: 'default', step: null, jobId: null, started: null },
    ]);
    // A job the list does not have (yet): its step is known, its model and start are not.
    assert.deepEqual(queueAgents(health.slice(0, 1), [], terms), [
      { queue: 1, runner: 'claude', model: null, step: 'alpha:F-001-T01', jobId: 'job-1', started: null },
    ]);
  });

  it('reads on from where it was and keeps the last words when the agent goes on in silence', async () => {
    const asked: number[] = [];
    let actions = [action(1, 'message', 'I read the step.\nThen I start.'), action(2, 'command', 'npm test')];
    const lines = new LastLines({
      codingJobActions: (_: string, after: number) => {
        asked.push(after);
        const next = actions.find((a) => a.seq > after);
        return {
          actions: next ? [next] : [],
          cursor: next?.seq ?? after,
          earlier: 0,
          more: !!next && next.seq < actions.length,
        };
      },
    });
    assert.equal(await lines.of('job-1'), 'I read the step. Then I start.');
    actions = [...actions, action(3, 'message', 'The tests pass.')];
    assert.equal(await lines.of('job-1'), 'The tests pass.');
    assert.equal(await lines.of('job-1'), 'The tests pass.');
    assert.deepEqual(asked, [0, 1, 2, 3]);
  });

  it('a runner whose actions are not parsed gives the last line it printed; no job, or no word yet, gives none', async () => {
    let text = 'first\nsecond line\n\n';
    const lines = new LastLines({
      codingJobActions: () => ({ actions: [], cursor: 0, earlier: 0, more: false, reason: 'not parsed' }),
      codingJobOutput: (_: string, after: number) => ({
        text: text.slice(after),
        offset: text.length,
        truncated: false,
        done: false,
      }),
    });
    assert.equal(await lines.of('job-1'), 'second line');
    text += '\n';
    assert.equal(await lines.of('job-1'), 'second line');
    assert.equal(await new LastLines({}).of('job-1'), null);
    const broken = new LastLines({
      codingJobActions: () => {
        throw new Error('no answer');
      },
    });
    assert.equal(await broken.of('job-1'), null);
  });

  it('serves it to a signed-in reader, and says when NERV has no queues', async () => {
    const store = new Store(':memory:');
    const token = 'c'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = (path: string, auth = true) =>
      fetch(origin + path, { headers: auth ? { authorization: 'Bearer ' + token } : {} });
    try {
      assert.equal((await get('/api/queues/agents')).status, 404);
      Object.assign(store, {
        // F-185-T43: Q-02 is off the River, so its agent is not served.
        queueHealth: () =>
          queueHealth(
            [status(1, { job: running }), status(2, { control: 'stopped' })],
            new Map(),
            new Date(STARTED),
            'en',
          ),
        queueControls: () => [{ queue: 2, control: 'stopped', since: STARTED, removed: true }],
        codingJobList: async () => [job()],
        codingJobActions: () => ({ actions: [action(1, 'message', 'Half done.')], cursor: 1, earlier: 0, more: false }),
      });
      assert.equal((await get('/api/queues/agents', false)).status, 401);
      assert.equal((await get('/api/queues/agents?x=1')).status, 400);
      assert.deepEqual(await (await get('/api/queues/agents')).json(), {
        agents: [
          {
            queue: 1,
            runner: 'claude',
            model: 'opus',
            step: 'alpha:F-001-T01',
            jobId: 'job-1',
            started: STARTED,
            line: 'Half done.',
          },
        ],
      });
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
    }
  });
});
