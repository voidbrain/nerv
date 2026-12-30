// F-185-T48: a queue stood for hours because the texts of a batch's repairs together were over what a start may hold. A
// start takes the steps that fit, the rest gets its own after them, and a step too long alone is named. The real store,
// Save, cover and job rows; only the jobs are faked. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { jobBrief } from '../src/batch-brief.ts';
import { evidenceOf } from '../src/keeper-evidence.ts';
import { keeperReaders } from '../src/keeper-readers.ts';
import { ROUTES } from '../src/keeper-routes.ts';
import { repairNote } from '../src/keeper-ticket.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { startQueueStep, QUEUE_PROMPT, type StartStepParams } from '../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { RpcFault } from '../src/rpc.ts';
import { Store } from '../src/store.ts';

const R = [1, 2, 3].map((n) => `alpha:K-00${n}-T01`);
const S = [1, 2].map((n) => `alpha:F-001-T0${n}`);
const node = (id: string, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: 'alpha',
    stepId: id.slice(6),
    kind: 'step',
    title: `Invented ${id}`,
    lane: 'agent',
    state: 'available',
    status: 'planned',
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: 1,
    prs: [],
    claim: null,
    block: null,
    ownerKind: null,
    ...extra,
  }) as unknown as WorkGraphNode;
const NOW = new Date('2030-01-08T09:00:00.000Z');

const ends: (() => void)[] = [];
afterEach(() => ends.splice(0).forEach((end) => end()));

/** Queue 1 under the owner's Save, its batch frozen; what each job was told is kept. */
function queue(
  steps: string[],
  notes: Record<string, string>,
  deps: Partial<QueueSupervisorDeps> = {},
  nodes: WorkGraphNode[] = steps.map((s) => node(s)),
) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-long-batch-'));
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.queueNow = () => NOW;
  const queues = store.queues();
  queues.freeze(1, steps, new Date('2030-01-05T09:00:00.000Z'));
  const starts: StartStepParams[] = [];
  const told: (string | undefined)[] = [];
  /** NERV takes no start now. */
  const busy = { on: false };
  const supervisor = new QueueSupervisor({
    db: store.db,
    settings: () => store.forecastSettings().get(),
    nodes: async () => nodes,
    repos: () => ['alpha'],
    queueRunner: () => ({ runner: 'claude', model: 'default' }),
    localModel: () => undefined,
    language: () => 'en',
    note: (s) => notes[s],
    approval: () => null,
    act: async () => assert.fail('no card is made'),
    startStep: async (p) => {
      const start = (input: { prompt?: string }) => {
        told.push(input.prompt);
        return { jobId: `job-${starts.push(p)}` };
      };
      return startQueueStep({ db: store.db, grants: queues.grants, queues, count: 1, start }, p);
    },
    coverBatch: async (p) => {
      if (busy.on) throw new RpcFault(-32001, 'Process queue is full.');
      return store.queueCoverBatch(p);
    },
    now: () => NOW,
    ...deps,
  });
  store.saveQueueSetting(
    {
      queues: 1,
      runs: [{ runner: 'claude', model: 'default', start: 'now' }],
      seen: store.forecastSettings().get(),
      save: [{ queue: 1, grant: null, agent: 'claude' }],
    },
    'page',
  );
  return {
    queues,
    starts,
    told,
    busy,
    supervisor,
    states: () => queues.current(1)!.steps.map((s) => s.state),
    status: () => supervisor.status().find((s) => s.queue === 1)!,
    /** The running job ends and reports its step done. */
    done: async () => {
      const { step } = starts.at(-1)!;
      queues.grants.endJob(`job-${starts.length}`, 'ended', 'done', NOW);
      queues.progress(1, step, { state: 'done', pr: 9 }, NOW, nodes);
      await supervisor.tick();
    },
  };
}
const long = (name: string, n = 2_500) => `${name} ${'x'.repeat(n)} end of ${name}`;

describe('F-185-T48 a batch whose texts are too long together', () => {
  const notes = Object.fromEntries(R.map((s) => [s, long(s)]));

  it('starts with the steps that fit; each other one gets its own start, in order, once and with its whole text', async () => {
    const h = queue(R, notes);
    await h.supervisor.tick();
    assert.equal(h.status().wait, null, 'nothing waits');
    await h.done();
    await h.done();
    await h.done();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      R,
    );
    R.forEach((s, i) => assert.ok(h.told[i]!.includes(notes[s]!), `${s} is told all`));
    assert.equal(new Set(h.starts.map((s) => s.approval)).size, 3, 'each start has the approval that covered it');
    assert.deepEqual(h.states(), ['done', 'done', 'done']);
  });

  it('a step that waits for other work keeps none of those after it from starting', async () => {
    const nodes = [
      node(R[0]!, { state: 'locked', dependsOn: ['alpha:F-009-T01'] }),
      node(R[1]!),
      node('alpha:F-009-T01'),
    ];
    const h = queue(R.slice(0, 2), notes, {}, nodes);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [R[1]],
    );
    const { round } = h.queues.grants.get(1, 1)!;
    await h.supervisor.tick();
    assert.equal(h.queues.grants.get(1, 1)!.round, round, 'and no start is made again and again');
  });

  it('a job that ended with its step open is not started again by the start of the rest', async () => {
    const h = queue(R.slice(0, 2), notes);
    await h.supervisor.tick();
    h.queues.grants.endJob('job-1', 'ended', 'said nothing', NOW);
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      R.slice(0, 2),
    );
    await h.done();
    await h.supervisor.tick();
    assert.equal(h.starts.length, 2, 'the first one waits for its answer');
    assert.ok(h.status().wait);
  });

  it('NERV too busy for the start of the rest asks again, and starts nothing twice', async () => {
    const h = queue(R.slice(0, 2), notes);
    await h.supervisor.tick();
    h.queues.grants.endJob('job-1', 'ended', 'said nothing', NOW);
    h.busy.on = true;
    await h.supervisor.tick();
    assert.deepEqual(h.status().causes, ['nerv-busy']);
    h.busy.on = false;
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      R.slice(0, 2),
    );
  });

  it('a step too long alone is named with what to do, and stops no other', async () => {
    const steps = [R[0]!, S[0]!, S[1]!];
    const h = queue(steps, { [R[0]!]: long('repair', 9_000), [S[0]!]: long('note', 9_000) });
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [S[1]],
    );
    await h.done();
    assert.equal(h.starts.length, 1);
    assert.deepEqual(h.states(), ['open', 'open', 'done']);
    const { wait, causes } = h.status();
    assert.deepEqual(causes, ['card-size']);
    // The repair's text is NERV's own: the owner has nothing to shorten there.
    assert.match(wait!, /alpha:K-001-T01[^;]*NERV wrote[^;]*skip/);
    assert.doesNotMatch(wait!.split(';')[0]!, /your note|owner's note/);
    assert.match(wait!, /alpha:F-001-T01[^;]*shorten the owner's note/);
  });
});

describe('F-185-T48 what NERV read for a repair', () => {
  /** The longest start NERV makes for one repair: the brief of a full batch of steps to verify, and every line of its own. */
  const size = (kind: 'main-ci' | 'idle-prs', text: string) => {
    const repo = 'invented-long-name';
    const steps = [1, 2, 3, 4, 5].map((n) => ({ step: `${repo}:K-00${n}-T01`, brief: 'verify and close' }));
    const read = { text, mark: `-----${'0'.repeat(16)}-----` };
    const brief = `${ROUTES[kind].brief} An earlier try left the finding standing: do it another way.`;
    const found = `- ${repo}: Pull request #1234 has not moved for three days, and its last check on main is red.`;
    const note = repairNote({ found, read, brief, delicate: true }, 'it');
    const b = { queue: 3, batch: 100, steps: steps as never };
    const card = {
      ...{ queue: 3, batch: 100, frozen: NOW.toISOString(), template: QUEUE_PROMPT, brief: jobBrief(b) },
      steps: [{ step: steps[0]!.step, repo, runner: 'claude', model: 'claude-invented-model-1', note }],
    };
    return Buffer.byteLength(JSON.stringify(card));
  };

  it('always fits a start: of a long log the end, however its lines are written', async () => {
    const log = `${'\u001b[31m"early" \\ è line\u001b[0m\n'.repeat(900)}TypeError: the oven is off\n`;
    const runs = [1, 2, 3].map((n) => ({
      ...{ databaseId: n, workflowName: `Build ${n}`, conclusion: 'failure', status: 'completed' },
      ...{ headSha: 'a'.repeat(40), event: 'push' },
    }));
    const gh = async (args: string[]) => (args[1] === 'list' ? JSON.stringify(runs) : log);
    const said = await evidenceOf(new DatabaseSync(':memory:'), gh, {
      repo: 'alpha',
      kind: 'main-ci',
      subjects: ['ci'],
    });
    assert.ok('text' in said, JSON.stringify(said));
    assert.equal(said.text.split('the oven is off').length, 4, 'the end of each log is there');
    assert.ok(size('main-ci', said.text) <= 8_000, String(size('main-ci', said.text)));
  });
});

describe('F-185-T48 a queue that stands for such a reason', () => {
  const failed = { state: 'failed' as const, reason: 'not asked' };
  const look = async (project: string, since: string, causes: string[]) => {
    const health = { queue: 3, state: 'idle', batch: 89, wait: 'an invented reason', causes, since };
    const readers = keeperReaders({
      index: {
        liveIndexHealth: async () => failed,
        liveIndexGaps: async () => failed,
        queueHealth: () => [health as never],
      },
      folders: () => [],
      known: () => [project],
      gh: async () => '[]',
      now: () => NOW,
    });
    await readers.projects();
    return (await readers.look(project, { night: false }))['queues-stopped'];
  };
  const HOUR_AGO = '2030-01-08T08:00:00.000Z';

  it('is a finding of the keeper after 30 minutes, with its reason and since when', async () => {
    for (const cause of ['card-size', 'not-ready', 'start-failed']) {
      const said = await look('nerv', HOUR_AGO, [cause]);
      assert.ok(said && 'found' in said && said.found.length === 1, cause);
      assert.match(said.found[0]!.what, /Q-03, batch 89.*an invented reason/);
      assert.equal(said.found[0]!.since, HOUR_AGO);
    }
  });

  it('is none before that, for a wait that ends by itself, or in another project', async () => {
    assert.deepEqual(await look('nerv', '2030-01-08T08:45:00.000Z', ['card-size']), { found: [] });
    assert.deepEqual(await look('nerv', HOUR_AGO, ['pr-limit']), { found: [] });
    assert.equal(await look('alpha', HOUR_AGO, ['card-size']), undefined);
  });
});
