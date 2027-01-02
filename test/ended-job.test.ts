// B-640-T01: what a queue says of a job that ended with its step still open. The join: CodingJobs runs a fake agent and
// asks for the package card in a real Store, the job's end reaches the queue's rows, and the supervisor reads both.
// "Waits for you" is only for what the owner can decide, with that decision named. Invented steps and packages.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { at, keeperWorld, NIGHT, one } from './fixtures/keeper-round.ts';
import { CodingJobs } from '../src/coding-job-runner.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import type { InstallOutcome } from '../src/package-install.ts';
import { causeActor } from '../src/queue-idle.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import { Store } from '../src/store.ts';

const dirs: string[] = [];
const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const S1 = 'sample:F-001-T01';
const S2 = 'sample:F-001-T02';
const node = (id: string, status = 'planned'): WorkGraphNode =>
  ({
    id,
    repo: 'sample',
    stepId: id.slice('sample:'.length),
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status,
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
  }) as unknown as WorkGraphNode;
const REQUEST =
  'I stopped with a package request.\nNERV-PACKAGE-REQUEST {"name":"tiny-date","version":"1.2.3","why":"parse dates"}';

/** A queue with a batch of `steps`; the first job's agent answers `reply`, a later one waits for `finish`. */
function setup(
  reply: string,
  options: {
    steps?: string[];
    install?: InstallOutcome;
    /** The open or merged pull requests of the job's branch, as GitHub names them. */
    prs?: number[];
    /** gh does not answer. */
    down?: boolean;
    approved?: string[];
    language?: 'en' | 'it';
    status?: string;
  } = {},
) {
  const root = mkdtempSync(join(tmpdir(), 'nerv-ended-job-'));
  dirs.push(root);
  const repo = join(root, 'sample');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  const identity = ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t'];
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, ...identity, 'commit', '-qm', 'a']);
  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
  const store = new Store(join(root, 'nerv.db'));
  stores.push(store);
  const queues = new QueueStore(store.db);
  let runs = 0;
  let finish = () => {};
  const later = new Promise<void>((done) => (finish = done));
  const jobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
    runnerFor: () => async () => {
      const first = ++runs === 1;
      if (!first) await later;
      return { testPassed: true, testSummary: first ? reply : 'ok', tokens: 1, costUsd: 0 };
    },
    // B-651-T01: the look before the card finds nothing; the install itself may still fail.
    installPackage: async (i) => (i.dryRun ? undefined : options.install) ?? { ok: true, commit },
    packageAllowlist: () => options.approved ?? [],
    requestPackageApproval: (c) => store.proposePackageCard(c),
    notify: () => {},
    onJobEnd: (runId, state, reason, end) => queues.grants.endJob(runId, state, reason, new Date(), end),
  });
  store.codingJobs = jobs;
  const starts: string[] = [];
  const notes: string[] = [];
  const cards = new Map<string, StartBatchCard>();
  const steps = options.steps ?? [S1];
  const first = steps[0]!;
  let clock: Date | undefined;
  const supervisor = new QueueSupervisor({
    now: () => clock ?? new Date(),
    db: store.db,
    settings: () => ({ queues: 1 }),
    nodes: async () => steps.map((id) => node(id, options.status)),
    repos: () => ['sample'],
    queueRunner: () => DEFAULT_QUEUE_RUNNER,
    localModel: () => undefined,
    language: () => options.language ?? 'en',
    note: () => undefined,
    approval: (id) => (cards.has(id) ? { decision: null, expires: '2099-01-01T00:00:00.000Z' } : null),
    act: async (action) => {
      cards.set('batch-card', action.args as unknown as StartBatchCard);
      return { approvalId: 'batch-card', outcome: 'approval', reason: 'invented' };
    },
    startStep: async (p) => {
      starts.push(p.step);
      const { round } = queues.grants.get(p.queue, p.batch)!;
      const claim = queues.grants.claimJob({ ...p, runner: 'claude', model: 'default', round });
      const sortie = store.ledger.openSortie('owner', 'job', 'trusted');
      const { jobId } = jobs.start(
        { repoId: 'sample', agent: 'claude', prompt: 'Work', stepId: p.step.slice('sample:'.length) },
        sortie,
      );
      queues.grants.setJobId(claim, jobId);
      return { state: 'running', jobId };
    },
    notify: (message) => notes.push(message),
    timeZone: () => 'UTC',
    branchPrs: async () => {
      if (options.down) throw new Error('gh did not answer');
      return options.prs ?? [];
    },
    cancelCard: async (id) => store.decide(id, 'reject', 'queue-supervisor'),
  });
  // A step that is implemented runs only to be checked.
  const brief = 'verify and close (implemented): PR #7 merged';
  const briefs = options.status === 'implemented' ? { briefs: Object.fromEntries(steps.map((s) => [s, brief])) } : {};
  queues.freeze(1, steps, new Date(), briefs);
  return {
    store,
    jobs,
    queues,
    starts,
    notes,
    /** One pass; `now`: what the supervisor's clock says from here on. */
    tick: (now?: Date) => {
      if (now) clock = now;
      return supervisor.tick();
    },
    status: () => supervisor.status().find((s) => s.queue === 1)!,
    step: () => queues.current(1, 1)!.steps.find((s) => s.step === first)!,
    finish: () => finish(),
    /** Starts the batch and waits for its first job's end. */
    firstJob: async () => {
      await supervisor.tick();
      approveStartBatch(
        { grants: queues.grants, queues, count: 1 },
        cards.get('batch-card') as unknown as Record<string, unknown>,
        'batch-card',
      );
      await supervisor.tick();
      assert.deepEqual(starts, [first]);
      const { jobId } = queues.grants.jobs(1, 1)[0]!;
      await jobs.settled(jobId);
      return jobId;
    },
    packageCard: () =>
      store.ledger.pendingApprovals(new Date(), 20).find((a) => a.card.tool === 'coding.install_package'),
  };
}
const STOPPED: InstallOutcome = { ok: false, why: 'npm could not resolve tiny-date@1.2.3' };
const NOT_YOURS = /waits for you|Mark it done|aspetta te|Segnalo fatto/;

describe('B-640-T01 a job that ended with its step still open', () => {
  it('looks again for a pull request that NERV opened after the first look, and says the end once', async () => {
    const prs: number[] = [];
    const h = setup('Part of it is done.', { prs });
    await h.firstJob();
    await h.tick();
    assert.equal(h.step().state, 'open');
    await h.tick();
    assert.ok(h.notes.length <= 1, h.notes.join());
    prs.push(12);
    await h.tick();
    assert.deepEqual([h.step().state, h.step().pr], ['done', 12]);
  });

  it("marks the step done from the job's own pull request, also before the index knows it, and goes on", async () => {
    const h = setup('Part of it is done.', { steps: [S1, S2], prs: [12] });
    await h.firstJob();
    await h.tick();
    assert.deepEqual([h.step().state, h.step().pr], ['done', 12]);
    assert.match(h.step().note!, /ended without reporting; marked done from its PR #12/);
    assert.deepEqual(h.starts, [S1, S2], 'the next step starts');
    h.finish();
  });

  it('leaves out a step whose package NERV could not add, says what is missing and who adds it, and goes on', async () => {
    const h = setup(REQUEST, { steps: [S1, S2], install: STOPPED, approved: ['tiny-date@1.2.3'] });
    const job = await h.firstJob();
    await h.tick();
    const { state, note } = h.step();
    assert.equal(state, 'skipped');
    assert.match(note!, /a package is missing: tiny-date@1\.2\.3: npm could not resolve/);
    assert.match(note!, /a coding session outside the queue adds it; nothing for you to press/);
    assert.ok(note!.includes(`coding/${job}`), note!);
    assert.deepEqual(h.starts, [S1, S2], 'the next step starts');
    assert.doesNotMatch([...h.notes, note, h.status().wait ?? ''].join('\n'), NOT_YOURS);
    h.finish();
  });

  it('says it in Italian too, also for a request that NERV cannot read', async () => {
    const h = setup('NERV-PACKAGE-REQUEST {"name":"tiny-date"}', { language: 'it' });
    await h.firstJob();
    await h.tick();
    assert.equal(h.step().state, 'skipped');
    assert.match(h.step().note!, /manca un pacchetto: .*lo aggiunge una sessione di lavoro fuori dalla coda/);
    assert.doesNotMatch([...h.notes, h.step().note].join('\n'), NOT_YOURS);
  });

  it('names the package card while it waits for the owner, and asks nothing else', async () => {
    const h = setup(REQUEST);
    await h.firstJob();
    await h.tick();
    const card = h.packageCard()!;
    assert.match(h.status().wait!, /F-001-T01 asks for tiny-date@1\.2\.3: waits for your yes or no on its card/);
    assert.deepEqual(h.status().causes, ['card']);
    assert.equal(h.status().approval, card.id);
    assert.equal(h.step().state, 'open');
    assert.deepEqual(h.notes, []);
  });

  it('B-651-T03: a repair whose package Dependabot has by now takes its card back and leaves the queue, as no try', async () => {
    const h = setup(REQUEST, { steps: ['sample:K-001-T01'] });
    let prs = [{ number: 12, name: 'tiny-date' }];
    const s = keeperWorld({ evidence: async () => ({ held: 'Dependabot has it in #12.', prs }) as never }, h.store.db);
    s.look('sample', 'security-alerts', [one('Security alerts are open.', 'alerts')]);
    s.round.repairs.settle(at(NIGHT));
    const { repairs } = s.round;
    repairs.hand(repairs.repairs()[0]!, { text: 'Update tiny-date to 1.2.3.' }, at(NIGHT));
    await h.firstJob();
    await h.tick();
    assert.ok(h.packageCard(), 'it asks for its package');
    await s.tick('2030-03-10T01:10:00Z');
    await h.tick();
    assert.equal(h.packageCard(), undefined, 'the owner is asked nothing');
    assert.equal(h.step().state, 'skipped');
    assert.match(h.step().note!, /Dependabot has it: tiny-date in #12/);
    prs = [];
    await s.tick('2030-03-10T01:20:00Z');
    assert.deepEqual([repairs.repairs()[0]!.state, repairs.repairs()[0]!.misses], ['open', 0]);
    assert.deepEqual(
      repairs.nodes(['sample']).filter((n) => n.state !== 'done'),
      [],
    );
  });

  it('after a no, or a card nobody answered, names what the owner can still do', async () => {
    for (const [answer, said] of [
      ['reject', /you refused tiny-date@1\.2\.3 for sample:F-001-T01: skip the step or start it again/],
      ['expired', /tiny-date@1\.2\.3 for sample:F-001-T01 got no answer in time: start the step again.*or skip it/],
    ] as const) {
      const h = setup(REQUEST);
      await h.firstJob();
      if (answer === 'reject') h.store.decide(h.packageCard()!.id, 'reject', 'telegram');
      else h.store.db.prepare("UPDATE approvals SET expires = '2000-01-01T00:00:00.000Z'").run();
      await h.tick();
      assert.match(h.status().wait!, said);
      assert.deepEqual(h.status().causes, ['owner']);
    }
  });

  for (const approved of [true, false])
    it(`says that the job goes on while it runs with its package (${approved ? 'pre-approved' : 'after the yes'})`, async () => {
      const h = setup(REQUEST, approved ? { approved: ['tiny-date@1.2.3'] } : {});
      const job = await h.firstJob();
      if (!approved) await h.store.decide(h.packageCard()!.id, 'approve', 'telegram').pending;
      await h.tick();
      assert.match(h.status().wait!, /the job on sample:F-001-T01 started again and goes on/);
      assert.deepEqual(h.notes, []);
      h.finish();
      const again = h.jobs.list().find((j) => j.jobId !== job)!;
      await h.jobs.settled(again.jobId);
      await h.tick();
      // B-666 changed this deliberately: a session finishes the step.
      assert.match(h.status().wait!, /a coding session finishes it; nothing for you to press/);
    });

  it('leaves the step out when the install fails after the yes', async () => {
    const h = setup(REQUEST, { install: STOPPED });
    await h.firstJob();
    await h.store.decide(h.packageCard()!.id, 'approve', 'telegram').pending;
    await h.tick();
    assert.equal(h.step().state, 'skipped');
    assert.match(h.step().note!, /tiny-date@1\.2\.3: npm could not resolve/);
  });

  // F-185-T52: a step whose check ended with it still implemented waits for a look, not "to be marked done".
  for (const [language, said] of [
    ['en', /needs a look at the running NERV/],
    ['it', /serve uno sguardo a NERV in esecuzione/],
  ] as const)
    it(`names the look at the running NERV for an implemented step, in ${language}`, async () => {
      const h = setup('I looked at it.', { status: 'implemented', language });
      await h.firstJob();
      await h.tick();
      assert.match(h.status().wait!, said);
      assert.deepEqual(h.status().causes, ['look']);
      assert.doesNotMatch(h.status().wait!, NOT_YOURS);
    });

  // B-666: a session finishes such a step, so neither the River nor the message puts it on the owner.
  for (const [language, said, noted] of [
    ['en', /a coding session finishes it; nothing for you to press/, /ended without reporting its step/],
    ['it', /lo finisce una sessione di lavoro; tu non devi premere nulla/, /finito senza riportare il suo passo/],
  ] as const)
    it(`puts a job that only did not report its step on a session, not on the owner, in ${language}`, async () => {
      const h = setup('I looked at it.', { language });
      await h.firstJob();
      await h.tick();
      assert.match(h.status().wait!, said);
      assert.doesNotMatch(h.status().wait!, NOT_YOURS);
      assert.deepEqual(h.status().causes.map(causeActor), ['agent']);
      const notes = h.notes.filter((n) => noted.test(n));
      assert.equal(notes.length, 1);
      assert.match(notes[0]!, said);
      assert.doesNotMatch(notes[0]!, NOT_YOURS);
    });

  // Review of #3417: nobody is started for such a step, so the queue lets it go and never stands on it.
  const LATER = () => new Date(Date.now() + 11 * 60_000);
  for (const [language, said] of [
    ['en', /NERV leaves the step out.*it comes back when its record or its pull request changes/],
    ['it', /NERV lascia fuori il passo.*torna quando cambia il suo record o la sua pull request/],
  ] as const)
    it(`lets a step go whose job reported nothing and opened no pull request, and goes on, in ${language}`, async () => {
      const h = setup('I looked at it.', { steps: [S1, S2], language });
      const job = await h.firstJob();
      await h.tick(LATER());
      const { state, note } = h.step();
      assert.equal(state, 'skipped');
      assert.match(note!, said);
      assert.ok(note!.includes(`coding/${job}`), note!);
      assert.doesNotMatch(note!, NOT_YOURS);
      assert.deepEqual(h.starts, [S1, S2], 'the next step starts');
      h.finish();
    });

  it('starts such a step again once it is opened again', async () => {
    // Two steps: a batch whose only step is let go has ended.
    const h = setup('I looked at it.', { steps: [S1, S2] });
    await h.firstJob();
    await h.tick(LATER());
    assert.equal(h.step().state, 'skipped');
    h.queues.progress(1, S1, { state: 'open' }, LATER());
    h.finish();
    await h.jobs.settled(h.queues.grants.jobs(1, 1).find((j) => j.step === S2)!.jobId);
    await h.tick(LATER());
    assert.deepEqual(h.starts, [S1, S2, S1]);
  });

  // Review of #3417: the supervisor may not have run during the ten minutes, and a pull request may come late.
  it('never leaves a step out on the pass that marked it done from its pull request', async () => {
    const h = setup('Part of it is done.', { steps: [S1, S2], prs: [12] });
    await h.firstJob();
    await h.tick(LATER());
    assert.deepEqual([h.step().state, h.step().pr], ['done', 12]);
    h.finish();
  });

  it('looks for the pull request once more before it leaves a step out, and never leaves one out unasked', async () => {
    // One step: while another step's job runs, the queue looks at no ended one.
    const options = { prs: [] as number[], down: false };
    const h = setup('Part of it is done.', options);
    await h.firstJob();
    await h.tick();
    options.down = true;
    await h.tick(LATER());
    assert.equal(h.step().state, 'open', 'gh did not answer: nothing is decided');
    options.down = false;
    options.prs.push(12);
    await h.tick(LATER());
    assert.deepEqual([h.step().state, h.step().pr], ['done', 12]);
  });

  it('links a pull request that comes after the step was left out', async () => {
    const options = { steps: [S1, S2], prs: [] as number[] };
    const h = setup('Part of it is done.', options);
    await h.firstJob();
    await h.tick(LATER());
    assert.equal(h.step().state, 'skipped');
    options.prs.push(12);
    await h.tick(new Date(Date.now() + 60 * 60_000));
    assert.deepEqual([h.step().state, h.step().pr], ['done', 12]);
    h.finish();
  });

  for (const [language, said] of [
    ['en', /waits 10 minutes for its pull request.*leaves the step out.*no session is started for it/],
    ['it', /aspetta 10 minuti la sua pull request.*lascia fuori il passo.*nessuna sessione parte per lui/],
  ] as const)
    it(`says only what happens next to such a step, on the River and in the inbox, in ${language}`, async () => {
      const h = setup('I looked at it.', { language });
      await h.firstJob();
      await h.tick();
      const told = [h.status().wait!, ...h.notes];
      assert.equal(told.length, 2);
      for (const words of told) {
        assert.match(words, said);
        assert.doesNotMatch(words, /session finishes|sessione di lavoro/);
      }
    });

  it('keeps an implemented step for its look, however late', async () => {
    const h = setup('I looked at it.', { status: 'implemented' });
    await h.firstJob();
    await h.tick(LATER());
    assert.equal(h.step().state, 'open');
    assert.deepEqual(h.status().causes, ['look']);
  });
});
