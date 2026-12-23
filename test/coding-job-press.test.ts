// F-216-T11 (owner, 2026-12-23): the owner's own press on the page starts a coding job, without an approval card. Only
// the page can send it; whatever anyone else proposes keeps its card.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import type { CodingJobs } from '../src/coding-job-runner.ts';
import { databasePath } from '../src/config.ts';
import { clearDrain, EvaLockedError, requestDrain } from '../src/eva-jobs.ts';
import { builtinTools } from '../src/executors.ts';
import { ApiCreditSpend } from '../src/claude-sdk-runner.ts';
import { communicationGraph } from '../src/rpc.ts';
import { localDay } from '../src/chronicle.ts';
import { Runtime } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

const posix = { skip: process.platform === 'win32' };

function homeWith(t: TestContext, codingRepos: object[]): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-job-press-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ port: 4317, language: 'en', timeZone: 'Europe/Rome', codingRepos }),
  );
  return home;
}

/** A store whose coding jobs only record what they were asked. */
function storeWith(t: TestContext) {
  const home = homeWith(t, [{ id: 'alpha', localPath: '/nowhere/alpha', defaultBranch: 'main' }]);
  const store = new Store(databasePath(home), undefined, { home });
  t.after(() => store.close());
  const asked: unknown[] = [];
  const says: { refuses?: Error } = {};
  const job = (what: string) => (input: unknown) => {
    if (says.refuses) throw says.refuses;
    asked.push([what, input]);
    return { jobId: `job-${asked.length}`, state: 'running' };
  };
  store.codingJobs = {
    start: job('start'),
    followUp: job('followUp'),
    startedWith: (run: string) =>
      run === 'failed-1' ? { repoId: 'alpha', agent: 'claude', prompt: 'First words.' } : undefined,
    refusal: () => undefined,
    list: () => [],
  } as unknown as CodingJobs;
  const cards = () => store.db.prepare('SELECT count(*) AS n FROM approval_deliveries').get() as { n: number };
  return { store, asked, says, cards };
}

it('a press starts the job at once, without a card, and the ledger keeps it as the owner’s', posix, async (t) => {
  const { store, asked, cards } = storeWith(t);
  const done = await store.pressJob({
    press: randomUUID(),
    from: 'dashboard',
    start: { repoId: 'alpha', agent: 'claude-sdk', model: 'claude-sonnet-5-5', task: 'Sort the list.' },
  });
  assert.equal(done.started, 'job-1');
  assert.deepEqual(asked, [
    ['start', { repoId: 'alpha', agent: 'claude-sdk', model: 'claude-sonnet-5-5', prompt: 'Sort the list.' }],
  ]);
  assert.equal(cards().n, 0, 'no card reaches the owner');
  assert.equal((await store.approvals(5)).length, 0);
  const events = store.ledger.events(done.sortieId);
  const press = events.find((e) => e.kind === 'owner.press')!.payload as Record<string, unknown>;
  assert.equal(press.from, 'dashboard');
  const kept = store.db.prepare('SELECT args FROM actions WHERE sortie_id=?').get(done.sortieId) as { args: string };
  assert.deepEqual(JSON.parse(kept.args), {
    repoId: 'alpha',
    agent: 'claude-sdk',
    model: 'claude-sonnet-5-5',
    prompt: 'Sort the list.',
  });
  const row = store.db
    .prepare('SELECT a.decision, a.source FROM approvals a JOIN actions x ON x.id=a.action_id WHERE x.sortie_id=?')
    .get(done.sortieId);
  assert.deepEqual({ ...row }, { decision: 'approve', source: 'owner-press' });
});

it('a double press starts one job, and says the same one', posix, async (t) => {
  const { store, asked } = storeWith(t);
  const ask = {
    press: randomUUID(),
    from: 'phone' as const,
    start: { repoId: 'alpha', agent: 'claude' as const, stepId: 'F-001-T02' },
  };
  const both = await Promise.all([store.pressJob(ask), store.pressJob(ask)]);
  assert.deepEqual(
    both.map((d) => d.started),
    ['job-1', 'job-1'],
  );
  assert.equal((await store.pressJob(ask)).started, 'job-1');
  assert.equal(asked.length, 1);
  assert.match(JSON.stringify(asked[0]), /Work on backlog step F-001-T02/);
});

it('Try again takes what the job was started with; Ask for changes goes on in its folder', posix, async (t) => {
  const { store, asked } = storeWith(t);
  await store.pressJob({ press: randomUUID(), from: 'dashboard', again: 'failed-1' });
  await store.pressJob({ press: randomUUID(), from: 'dashboard', changes: { jobId: 'job-9', prompt: 'Only types.' } });
  assert.deepEqual(asked, [
    ['start', { repoId: 'alpha', agent: 'claude', prompt: 'First words.' }],
    ['followUp', { jobId: 'job-9', prompt: 'Only types.' }],
  ]);
  await assert.rejects(store.pressJob({ press: randomUUID(), from: 'dashboard', again: 'other' }), /start a new job/);
  assert.equal(asked.length, 2);
});

it('the existing refusals hold, in words the page can show', posix, async (t) => {
  const { store, asked, says } = storeWith(t);
  const press = () =>
    store.pressJob({ press: randomUUID(), from: 'dashboard', start: { repoId: 'alpha', agent: 'claude', task: 'x' } });
  const holder = { id: 'coding-1', key: 'coding:alpha', state: 'running' };
  says.refuses = new EvaLockedError(holder as ConstructorParameters<typeof EvaLockedError>[0]);
  const busy = await press();
  assert.equal(busy.started, undefined);
  assert.match(busy.failure!.en.reason, /already works in this project/);
  assert.match(busy.failure!.it.reason, /in questo progetto/);
  says.refuses = undefined;
  requestDrain(store.db, 'update');
  const draining = await press();
  assert.match(draining.failure!.en.reason, /update/);
  clearDrain(store.db);
  assert.equal(asked.length, 0);
  await assert.rejects(
    store.pressJob({ press: randomUUID(), from: 'dashboard', start: { repoId: 'beta', agent: 'claude', task: 'x' } }),
    /not in codingRepos/,
  );
  assert.equal((await press()).started, 'job-1', 'and then it starts');
});

it('the daily API-credit limit refuses in the form, before anything starts', posix, async (t) => {
  const home = homeWith(t, [{ id: 'alpha', localPath: '/nowhere/alpha', defaultBranch: 'main' }]);
  const store = new Store(databasePath(home), undefined, { home });
  t.after(() => store.close());
  const spend = new ApiCreditSpend(store.db);
  spend.settle(spend.reserve(localDay(new Date().toISOString(), 'Europe/Rome'), 5), 5);
  const start = { repoId: 'alpha', agent: 'claude-sdk' as const, task: 'x' };
  const full = await store.pressJob({ press: randomUUID(), from: 'dashboard', start });
  assert.equal(full.started, undefined);
  assert.match(full.failure!.en.reason, /limit for API credit today/);
  assert.match(full.failure!.it.reason, /limite di credito API di oggi/);
  assert.deepEqual(store.codingJobs!.list(), []);
});

it('a stop between the press and the start leaves nothing open, and the owner is told once', posix, async (t) => {
  const { store, asked } = storeWith(t);
  const stopped = join(store.home!, 'stopped.db');
  // Another reader sees the whole press at once: never an open request without its decision.
  const reader = new DatabaseSync(databasePath(store.home!), { readOnly: true });
  t.after(() => reader.close());
  const seen = () => reader.prepare("SELECT count(*) AS n FROM sorties WHERE source='owner-press'").get()!.n;
  const { decide, authorize } = store.ledger;
  store.ledger.decide = (...args) => {
    assert.equal(seen(), 0);
    return decide.apply(store.ledger, args);
  };
  store.ledger.authorize = (...args) => {
    assert.equal(seen(), 1);
    store.db.prepare('VACUUM INTO ?').run(stopped);
    return authorize.apply(store.ledger, args);
  };
  const ask = {
    press: randomUUID(),
    from: 'dashboard' as const,
    start: { repoId: 'alpha', agent: 'claude' as const, stepId: 'F-001-T02' },
  };
  await store.pressJob(ask);
  assert.equal(asked.length, 1);

  const after = new Store(stopped, undefined, { home: store.home! });
  t.after(() => after.close());
  after.closeUnrunApprovals();
  after.closeUnrunApprovals();
  const open = after.db.prepare("SELECT count(*) AS n FROM sorties WHERE status='open'").get()!.n;
  assert.equal(open, 0);
  assert.equal(after.inboxPage().items.filter((i) => i.kind === 'brief').length, 1);
  const again = await after.pressJob(ask);
  assert.equal(again.started, undefined, 'the same press never starts it later');
  assert.ok(again.failure);
});

it('a refusal keeps no secret in the ledger', posix, async (t) => {
  const { store, says } = storeWith(t);
  const secret = 'ghp_inventedINVENTED0123456789ABCD';
  says.refuses = new Error(`The agent said ${secret}.`);
  const { sortieId } = await store.pressJob({ press: randomUUID(), from: 'dashboard', again: 'failed-1' });
  const kept = store.ledger.events(sortieId).find((e) => e.kind === 'owner.press_refused')!;
  assert.match(JSON.stringify(kept.payload), /The agent said/);
  assert.ok(!JSON.stringify(kept.payload).includes(secret));
});

it('what Misato, a queue or another base proposes still makes a card, and no tool is a press', posix, async (t) => {
  const { store, asked, cards } = storeWith(t);
  const sortie = store.ledger.openSortie('misato', 'start it', 'trusted');
  const args = { repoId: 'alpha', agent: 'claude', prompt: 'x' };
  const asks = store.runAction(sortie, { tool: 'coding.start_job', stage: 'production', args });
  assert.equal(asks.outcome, 'approval');
  assert.equal(cards().n, 1);
  assert.equal(asked.length, 0);
  assert.ok(!builtinTools.some((tool) => /press/.test(tool.name)));
  assert.deepEqual(
    communicationGraph
      .filter((edge) => (edge.methods as readonly string[]).includes('coding.press'))
      .map((edge) => [edge.from, edge.to]),
    [['coordinator', 'nervous']],
    'only the service itself passes a press on',
  );
});

it(
  'over HTTP: the page and a paired phone may press; the admin token and another web page may not',
  {
    ...posix,
    timeout: 120_000,
  },
  async (t) => {
    const base = mkdtempSync(join(tmpdir(), 'nerv-job-press-repo-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const repo = join(base, 'alpha');
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), '1\n');
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
    const home = homeWith(t, [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }]);
    const token = 'p'.repeat(32);
    const attacks: string[] = [];
    const runtime = new Runtime(databasePath(home), undefined, home, {
      codingAgentLog: join(home, 'agents.log'),
      freeGB: () => 100,
    });
    const api = makeServer(runtime, token, {
      language: 'en',
      timeZone: 'Europe/Rome',
      onAttack: (what) => void attacks.push(what),
    });
    await runtime.ready();
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const post = async (path: string, bearer: string | undefined, value: object, headers: object = {}) => {
      const res = await fetch(url + path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
          ...headers,
        },
        body: JSON.stringify(value),
      });
      return { status: res.status, body: (await res.json()) as Record<string, string> };
    };
    try {
      const login = await post('/api/session/codes', token, {});
      const session = (await post('/api/session/exchange', undefined, { code: login.body.code })).body.token!;
      const pairing = await post('/api/device/codes', token, {});
      const phone = (await post('/api/device/pair', undefined, { code: pairing.body.code, name: 'Phone' })).body.token!;
      const start = { repoId: 'alpha', agent: 'claude', task: 'Sort the list.' };
      const jobs = async () => (await runtime.codingJobList()).length;

      assert.equal((await post('/api/coding/press', undefined, { press: randomUUID(), start })).status, 401);
      assert.equal((await post('/api/coding/press', token, { press: randomUUID(), start })).status, 403);
      const elsewhere = { origin: 'https://elsewhere.example' };
      assert.equal((await post('/api/coding/press', session, { press: randomUUID(), start }, elsewhere)).status, 403);
      assert.equal(attacks.filter((a) => a.includes('elsewhere.example')).length, 1, 'and it is told as an attack');
      const plain = { 'content-type': 'text/plain' };
      assert.equal((await post('/api/coding/press', session, { press: randomUUID(), start }, plain)).status, 415);
      for (const wrong of [
        { start },
        { press: 'x', start },
        { press: randomUUID() },
        { press: randomUUID(), start, again: 'a' },
        { press: randomUUID(), start: { ...start, stepId: 'F-001-T02' } },
        { press: randomUUID(), start: { repoId: 'alpha', agent: 'claude' } },
        { press: randomUUID(), start: { ...start, laneId: 'l', startRef: 'main' } },
        { press: randomUUID(), start: { ...start, prompt: 'x' } },
        { press: randomUUID(), start: { ...start, agent: 'agy' } },
        { press: randomUUID(), start: { ...start, task: 'x'.repeat(8000) } },
        { press: randomUUID(), changes: { jobId: 'a' } },
        { press: randomUUID(), start, from: 'phone' },
      ])
        assert.equal(
          (await post('/api/coding/press', session, wrong)).status,
          400,
          JSON.stringify(wrong).slice(0, 120),
        );
      assert.equal(await jobs(), 0, 'nothing started so far');

      const once = { press: randomUUID(), start };
      const [a, b] = await Promise.all([
        post('/api/coding/press', session, once, { origin: url }),
        post('/api/coding/press', session, once, { origin: url }),
      ]);
      assert.equal(a.status, 200);
      assert.ok(a.body.started);
      assert.equal(b.body.started, a.body.started);
      assert.equal(await jobs(), 1);
      assert.equal((await runtime.approvals(5)).length, 0, 'no card');
      for (const end = Date.now() + 60_000; Date.now() < end;) {
        if ((await runtime.codingJobList())[0]?.state !== 'running') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const fromPhone = await post('/api/coding/press', phone, { press: randomUUID(), start });
      assert.ok(fromPhone.body.started, JSON.stringify(fromPhone.body));
    } finally {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      await runtime.close();
    }
  },
);
