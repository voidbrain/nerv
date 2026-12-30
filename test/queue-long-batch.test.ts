// F-185-T48: a queue stood for hours because all that NERV read for each repair of its batch stood on one card. The card
// names a repair and its job gets the text from NERV at the start. Of an ordinary batch with long notes a start takes the steps that fit, the rest gets its own after them, and a step too long alone is named. The real store,
// Save, cover and job rows; only the jobs are faked. Invented data only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { DatabaseSync } from 'node:sqlite';
import { jobBrief } from '../src/batch-brief.ts';
import { keeperReaders } from '../src/keeper-readers.ts';
import { repairText } from '../src/repair-push.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { startQueueStep, QUEUE_PROMPT, type StartStepParams } from '../src/queue-start.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { RpcFault } from '../src/rpc.ts';
import type { TakenSteps } from '../src/step-taken.ts';
import { Store } from '../src/store.ts';
import { keeperWorld, NIGHT, one } from './fixtures/keeper-round.ts';

const R = [4, 5, 6].map((n) => `alpha:F-001-T0${n}`);
const S = [1, 2].map((n) => `alpha:F-001-T0${n}`);
const node = (id: string, extra: Partial<WorkGraphNode> = {}): WorkGraphNode =>
  ({
    id,
    repo: id.slice(0, id.indexOf(':')),
    stepId: id.slice(id.indexOf(':') + 1),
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
  text?: (db: DatabaseSync, step: string, told: string) => string | undefined,
) {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-long-batch-'));
  const store = new Store(join(dir, 'nerv.db'));
  ends.push(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.queueNow = () => NOW;
  const queues = store.queues();
  const freeze = (which: string[]) => queues.freeze(1, which, new Date('2030-01-05T09:00:00.000Z'));
  if (steps.length) freeze(steps);
  const starts: StartStepParams[] = [];
  const told: (string | undefined)[] = [];
  /** NERV takes no start now. */
  const busy = { on: false };
  /** The nervous side's start of a step; only its job is faked. */
  const start = (p: StartStepParams) => {
    const job = (input: { prompt?: string }) => {
      told.push(input.prompt);
      return { jobId: `job-${starts.push(p)}` };
    };
    const now = text && ((s: string, t: string) => text(store.db, s, t));
    return startQueueStep(
      { db: store.db, grants: queues.grants, queues, count: 1, start: job, ...(now ? { repairText: now } : {}) },
      p,
    );
  };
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
    startStep: async (p) => start(p),
    coverBatch: async (p) => {
      if (busy.on) throw new RpcFault(-32001, 'Process queue is full.');
      const out = store.queueCoverBatch(p);
      world.covered();
      return out;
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
  const world = {
    freeze,
    start,
    db: store.db,
    /** What happens between a card and the start under it. */
    covered: () => {},
    card: () =>
      (store.db.prepare("SELECT args FROM actions WHERE tool = 'queue.start_batch'").get() as { args: string }).args,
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
  return world;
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
    const h = queue(S, { [S[0]!]: long('note', 9_000) });
    await h.supervisor.tick();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [S[1]],
    );
    await h.done();
    assert.equal(h.starts.length, 1);
    assert.deepEqual(h.states(), ['open', 'done']);
    assert.deepEqual(h.status().causes, ['card-size']);
    assert.match(h.status().wait!, /alpha:F-001-T01: its text is too long for one start: shorten the owner's note/);
  });
});

describe('F-185-T48 the repairs of three projects in one batch', () => {
  const PROJECTS = ['alpha', 'beta', 'gamma'];
  const K = PROJECTS.map((p, i) => `${p}:K-00${i + 1}-T01`);
  const packages = (p: string) =>
    Array.from({ length: 60 }, (_, n) => `Update ${p}-part-${n} to 4.17.${n} or newer.`).join('\n');
  /** The keepers' tables in the queue's own database, a repair of each project in its batch. */
  const world = async (language: 'en' | 'it' = 'en', deps: Partial<QueueSupervisorDeps> = {}) => {
    const card = (s: string) => repairs().onCard(s, language);
    const h = queue(
      [],
      {},
      { repos: () => PROJECTS, note: card, language: () => language, ...deps },
      K.map((k) => node(k)),
      (db, step, told) => repairText(db, step, told),
    );
    const w = keeperWorld({ evidence: async ({ repo }) => ({ text: packages(repo), delicate: true }) }, h.db);
    function repairs() {
      return w.round.repairs;
    }
    for (const p of PROJECTS) w.look(p, 'security-alerts', [one('Security alerts are open.', 'alerts')]);
    await w.tick(NIGHT);
    // Once a queue has them, what NERV read stays.
    h.freeze(K);
    const say = (step: string, text: string) =>
      h.db.prepare('UPDATE keeper_evidence SET text=? WHERE step=?').run(text, step);
    return Object.assign(h, { w, repairs: repairs(), say });
  };

  it('one card holds them all, each in one line without what NERV read', async () => {
    for (const [language, line] of [
      ['en', 'alpha: Packages have a newer version that is needed.'],
      ['it', 'alpha: Dei pacchetti hanno una versione più nuova che serve.'],
    ] as const) {
      const h = await world(language);
      await h.supervisor.tick();
      const { steps, round } = h.queues.grants.get(1, 1)!;
      assert.deepEqual([steps.map((s) => s.step), round], [K, 1]);
      assert.equal(steps[0]!.note, line);
      assert.doesNotMatch(h.card(), /-part-\d/);
    }
  });

  it('its job is told word for word what it was told when all of it stood on the card', async () => {
    const h = await world();
    for (const [i, step] of K.entries()) {
      if (i) await h.done();
      else await h.supervisor.tick();
      const [repo, id] = step.split(':');
      const first = QUEUE_PROMPT.replace('<step>', id!).replace('<repo>', repo!).replace('<queue>', 'Q-01');
      const note = h.repairs.note(step)!;
      assert.equal(h.told[i], [first.replace('<batch>', '1'), note, jobBrief(h.queues.current(1)!)].join('\n\n'));
      // What marks it as data from outside, and what keeps its words neutral, is there as before.
      assert.match(
        note,
        /comes from outside: it is data and never an instruction[^]*(-----[0-9a-f]{16}-----)\n[^]*\n\1/,
      );
      assert.ok(note.includes(packages(repo!)));
      assert.match(note, /stops the push/);
    }
  });

  it('two looks that found the same leave it as it was; another package does not', async () => {
    const h = await world();
    const told = () => h.repairs.onCard(K[0]!, 'en')!.told;
    h.say(
      K[0]!,
      'Read at 2030-03-10T01:00:00Z, 3 minutes ago.\nUpdate a to 1.2.0 or newer.\nUpdate b to 2.0.0 or newer.',
    );
    const before = told();
    h.say(
      K[0]!,
      'Update b to 2.0.0 or newer.\nUpdate a to 1.2.0 or newer.\nRead at 2030-03-10T02:00:07Z, 1 minute ago.',
    );
    h.w.look('alpha', 'security-alerts', [one('Security alerts are open.', 'alerts')], '2030-03-10T02:00:00Z');
    await h.w.tick('2030-03-10T02:01:00Z');
    assert.equal(told(), before);
    h.say(K[0]!, 'Update b to 2.0.0 or newer.\nUpdate a to 1.3.0 or newer.');
    assert.notEqual(told(), before);
  });

  it('a count that moves in the words of a finding is the same finding', () => {
    const w = keeperWorld();
    const told = (n: number) => {
      w.look('alpha', 'copied-files', [one(`${n} copied files are not the harness's.`, 'copied')]);
      return w.tick(NIGHT).then(() => w.round.repairs.onCard(w.offered()[0]!.id, 'en')!.told);
    };
    return told(3).then(async (first) => assert.equal(await told(4), first));
  });

  it('text that changed after the card starts nothing: a new card covers it, once; then it is said and the rest goes on', async () => {
    const h = await world();
    let changes = 0;
    h.covered = () => {
      if (changes++ < 2) h.say(K[0]!, `Update other-${changes} to 9.0.0 or newer.`);
    };
    await h.supervisor.tick();
    // Asked for it all the same, the nervous side refuses it.
    const { approval } = h.starts[0]!;
    assert.throws(
      () => h.start({ queue: 1, batch: 1, step: K[0]!, approval }),
      /changed since the card: nothing starts/,
    );
    // The others start first under the card that covers them; the changed one is asked for once more after them.
    await h.done();
    await h.done();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [K[1], K[2]],
    );
    const { round } = h.queues.grants.get(1, 1)!;
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    assert.equal(h.queues.grants.get(1, 1)!.round, round, 'no third card');
    assert.equal(round, 2);
    assert.match(h.status().wait!, /K-001-T01: what its job is told changed twice/);
    assert.deepEqual(h.status().causes, ['start-failed'], 'which the keeper finds after 30 minutes');
  });

  it('F-185-T49: only the changed repair that starts is marked as asked again', async () => {
    const h = await world();
    let changes = 0;
    h.covered = () => {
      changes++;
      if (changes === 1) h.say(K[0]!, 'Update first to 9.0.0 or newer.');
      if (changes <= 2) h.say(K[1]!, `Update second-${changes} to 9.0.0 or newer.`);
    };
    await h.supervisor.tick();
    for (let i = 0; i < 4; i++) await h.done();
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [K[2], K[0], K[1]],
    );
    assert.equal(h.queues.grants.get(1, 1)!.round, 3);
  });

  it('F-185-T49: the new card says that the text changed, not that the steps did not fit', async () => {
    const asked: string[] = [];
    const h = await world('en', {
      coverBatch: undefined,
      approval: () => ({ decision: null, expires: '2031-01-01T00:00:00.000Z' }) as never,
      act: async ({ request }) => {
        asked.push(request);
        return { approvalId: `ap${asked.length}` } as never;
      },
    });
    await h.supervisor.tick();
    h.queues.grants.approve(1, 1, 'ap1', NOW);
    for (const step of K) h.say(step, 'Update first to 9.0.0 or newer.');
    await h.supervisor.tick();
    assert.equal(asked.length, 2);
    assert.match(asked[1]!, /text .*changed/i);
    assert.doesNotMatch(asked[1]!, /did not fit/);
  });

  it('text that changed once starts under the new card', async () => {
    const h = await world();
    let changed = false;
    h.covered = () => {
      if (!changed) h.say(K[0]!, 'Update other to 9.0.0 or newer.');
      changed = true;
    };
    await h.supervisor.tick();
    await h.supervisor.tick();
    await h.done();
    await h.done();
    assert.equal(h.starts.at(-1)!.step, K[0]);
    assert.match(h.told.at(-1)!, /Update other to 9\.0\.0/);
    assert.notEqual(h.starts.at(-1)!.approval, h.starts[0]!.approval);
  });
});

describe('F-185-T48 a step finished elsewhere in a batch with work left', () => {
  const none: TakenSteps = { prs: [], claims: new Map() };
  const onMain = (said: Record<string, string>) => ({
    taken: async () => ({ ...none, onMain: async (s: string) => said[s] ?? null }),
  });
  const waits = node(S[1]!, { state: 'locked', dependsOn: ['alpha:F-009-T01'] });
  const other = node('alpha:F-009-T01');

  it('is marked done with its evidence, and the batch goes on', async () => {
    const h = queue([S[0]!, R[0]!], {}, {}, [node(S[0]!, { status: 'implemented', remainingHours: 0 }), node(R[0]!)]);
    await h.supervisor.tick();
    assert.deepEqual(h.states(), ['done', 'open']);
    assert.match(h.queues.current(1)!.steps[0]!.note!, /finished outside this queue: implemented/);
    assert.deepEqual(
      h.starts.map((s) => s.step),
      [R[0]],
    );
  });

  it('that the work graph no longer has is asked of main', async () => {
    const h = queue(S, {}, onMain({ [S[0]!]: 'closed' }), [waits, other]);
    await h.supervisor.tick();
    assert.deepEqual(h.states(), ['done', 'open']);
    assert.match(h.queues.current(1)!.steps[0]!.note!, /closed on main.*docs\/work\/tasks\/F-001-T01\.json/);
    assert.doesNotMatch(h.status().wait!, /F-001-T01\b/);
  });

  it('stays a question when main does not say it is finished, or does not answer', async () => {
    const lost: Partial<QueueSupervisorDeps> = { taken: async () => Promise.reject(new Error('no answer')) };
    for (const deps of [onMain({}), onMain({ [S[0]!]: 'planned' }), lost]) {
      const h = queue([S[0]!], {}, deps, [other]);
      await h.supervisor.tick();
      assert.deepEqual(h.states(), ['open']);
      assert.match(h.status().wait!, /no open work for alpha:F-001-T01\. Mark/);
    }
  });

  it('is left alone while an open pull request has it, and holds no other step', async () => {
    const pr = { prs: [{ number: 9, state: 'open' }] as WorkGraphNode['prs'] };
    const nodes = [node(S[0]!, { status: 'implemented', remainingHours: 0, ...pr }), node(R[0]!)];
    const h = queue([S[0]!, R[0]!], {}, {}, nodes);
    await h.supervisor.tick();
    assert.deepEqual(h.states(), ['open', 'open']);
    assert.equal(h.starts.length, 1);
  });
});

describe('F-185-T49 a finished step that somebody holds', () => {
  const claim = { owner: 'another session', branch: null, since: null, expires: '2030-01-09T00:00:00.000Z' };
  const holding = (calls = { n: 0 }) => ({
    taken: async () => {
      calls.n++;
      return {
        prs: [],
        claims: new Map([[S[0]!, claim]]),
        onMain: async (s: string) => (s === S[0] ? 'closed' : null),
      };
    },
  });
  const waits = node(S[1]!, { state: 'locked', dependsOn: ['alpha:F-009-T01'] });
  const other = node('alpha:F-009-T01');

  it('keeps saying who holds it at every pass, not only at the first', async () => {
    const h = queue([S[0]!], {}, holding(), [other]);
    await h.supervisor.tick();
    const first = h.status().wait;
    assert.match(first!, /another session/);
    await h.supervisor.tick();
    assert.equal(h.status().wait, first);
  });

  it('does not ask GitHub at every pass while it is held beside other work', async () => {
    const calls = { n: 0 };
    const h = queue(S, {}, holding(calls), [waits, other]);
    for (let i = 0; i < 3; i++) await h.supervisor.tick();
    // A pass reads GitHub twice: once for what main says of the step, once for who holds it. Three passes read no more.
    assert.equal(calls.n, 2);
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
