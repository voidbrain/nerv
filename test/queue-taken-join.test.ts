// B-516-T01: the join between the queue supervisor and what GitHub knows now. The live index reads a step's PRs from its
// record on main, where an open job PR is not named yet (the job names it on its own branch), and reads a claim only when
// something else in the repository changed; so a step can look free in the graph while a PR or a claim holds it. The
// supervisor's GitHub reads here are the real Runtime's, over a fake `gh`; the graph names neither PR nor claim.
// Invented data.
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { approveStartBatch, type StartBatchCard } from '../src/queue-start.ts';
import { QueueStore } from '../src/queue-store.ts';
import { QueueSupervisor, type QueueSupervisorDeps } from '../src/queue-supervisor.ts';
import { Runtime } from '../src/runtime.ts';
import { lookAfter } from '../src/updater-units.ts';
import { pages } from './fixtures/nerv-pages.ts';
import { readTaken, TakenUnread, unsureStart } from '../src/step-taken.ts';

const T = (n: number) => `alpha:F-001-T0${n}`;
const node = (id: string): WorkGraphNode =>
  ({
    id,
    repo: 'alpha',
    stepId: id.slice('alpha:'.length),
    kind: 'step',
    title: `Invented ${id}`,
    state: 'available',
    status: 'ready',
    agentReady: true,
    remainingHours: 1,
    dependsOn: [],
    category: 'code',
    runner: null,
    placement: null,
    prs: [],
    claim: null,
  }) as unknown as WorkGraphNode;

interface Github {
  prs?: { number: number; title: string; headRefName: string; files: { path: string }[]; changedFiles?: number }[];
  /** The claims registry's entries; null: the repository has no claims branch; 'down': GitHub does not answer. */
  claims?: { task: string; owner: string; state: string; expires: number }[] | null | 'down';
  /** B-638: the status of a step's file on main, by its ID; 'down': GitHub does not answer; 'broken': no JSON. A step left out has no file. */
  main?: Record<string, string>;
}

/** Approves queue 1's batch of `steps` and runs one more pass; the steps started, and what the queue says. */
async function pass(
  steps: string[],
  github: Github,
  language: 'en' | 'it' = 'en',
  taken?: QueueSupervisorDeps['taken'],
  prLimit?: number,
  rounds = 1,
) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-queue-taken-'));
  const bin = join(home, 'bin');
  mkdirSync(bin);
  const prs = (github.prs ?? []).map((p) => ({ body: '', isDraft: false, ...p }));
  const claims = github.claims ?? null;
  writeFileSync(
    join(bin, 'gh'),
    `#!/usr/bin/env node
const a = process.argv.slice(2);
const claims = ${JSON.stringify(claims)};
const main = ${JSON.stringify(github.main ?? {})};
const fail = (why) => { process.stderr.write(why + '\\n'); process.exit(1); };
if (a[0] === 'pr' && a[1] === 'list') 
  process.stdout.write(JSON.stringify(${JSON.stringify(prs)}.slice(0, Number(a[a.indexOf('--limit') + 1]))));
else if (a[0] === 'api' && a.some((x) => x.includes('.harness-claims.json'))) {
  if (claims === null) fail('gh: Not Found (HTTP 404)');
  if (claims === 'down') fail('gh: Bad Gateway (HTTP 502)');
  process.stdout.write(JSON.stringify({ version: 1, fence: 9, claims }));
} else if (a[0] === 'api' && a.some((x) => /^repos\\/voidbrain\\/alpha\\/contents\\/docs\\/work\\/tasks\\/[^/]+\\.json$/.test(x))) {
  const id = a[1].split('/').at(-1).slice(0, -'.json'.length);
  if (!main[id]) fail('gh: Not Found (HTTP 404)');
  if (main[id] === 'down') fail('gh: Bad Gateway (HTTP 502)');
  process.stdout.write(main[id] === 'broken' ? '{' : JSON.stringify({ id, status: main[id] }));
} else fail('fake gh: unknown ' + a.join(' '));
`,
  );
  chmodSync(join(bin, 'gh'), 0o755);
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timeZone: 'UTC' }));
  const path = process.env.PATH;
  process.env.PATH = bin + delimiter + path;
  const runtime = new Runtime(databasePath(home), undefined, home);
  const db = new DatabaseSync(':memory:');
  try {
    await runtime.ready();
    const real = (runtime as unknown as { queueSupervisor(): { deps: QueueSupervisorDeps } }).queueSupervisor().deps;
    const queues = new QueueStore(db);
    const cards: StartBatchCard[] = [];
    const started: string[] = [];
    let approved = false;
    const supervisor = new QueueSupervisor({
      ...real,
      ...(taken ? { taken } : {}),
      ...(prLimit !== undefined ? { prLimit } : {}),
      db,
      settings: () => ({ queues: 1 }),
      nodes: async () => steps.map(node),
      repos: () => ['alpha'],
      language: () => language,
      note: () => undefined,
      approval: () => ({
        decision: approved ? 'approve' : null,
        expires: new Date(Date.now() + 3_600_000).toISOString(),
      }),
      act: async (action: { args: Record<string, unknown> }) => {
        cards.push(action.args as unknown as StartBatchCard);
        return { approvalId: 'ap-1', outcome: 'approval', reason: 'Invented.' };
      },
      startStep: async (p: { step: string }) => {
        started.push(p.step);
        return { state: 'running', jobId: 'job-1' };
      },
      notify: () => undefined,
      freeGB: () => 100,
      coverBatch: undefined,
      next: undefined,
      sweep: undefined,
    } as unknown as QueueSupervisorDeps);
    queues.freeze(1, steps);
    await supervisor.tick();
    approveStartBatch(
      { grants: queues.grants, queues, count: 1 },
      cards[0] as unknown as Record<string, unknown>,
      'ap-1',
    );
    approved = true;
    for (let i = 0; i < rounds; i++) await supervisor.tick();
    const status = supervisor.status().find((s) => s.queue === 1)!;
    return { started, wait: status.wait ?? '', causes: status.causes };
  } finally {
    process.env.PATH = path;
    await runtime.close();
    db.close();
    rmSync(home, { recursive: true, force: true });
  }
}

const jobPr = {
  number: 582,
  title: 'F-001-T01: coding job f-001-t01-d6bb9458',
  headRefName: 'coding/f-001-t01-d6bb9458',
  files: [{ path: 'src/a.ts' }],
};
const claim = (task: string, extra: { state?: string; expires?: number } = {}) => ({
  task,
  owner: 'agent-a',
  state: 'active',
  expires: Date.now() + 3_600_000,
  ...extra,
});

describe('B-516-T01 the queue asks GitHub before it starts a step', { skip: process.platform === 'win32' }, () => {
  it('a step whose job PR is open, not named on main, is not started again; the River says so in en and it', async () => {
    const en = await pass([T(1)], { prs: [jobPr] });
    assert.deepEqual(en.started, []);
    assert.match(en.wait, /F-001-T01 is already in PR #582/);
    assert.ok(en.causes.includes('in-pr'));
    const it = await pass([T(1)], { prs: [jobPr] }, 'it');
    assert.deepEqual(it.started, []);
    assert.match(it.wait, /F-001-T01 è già nella PR #582/);
  });

  it("a job's PR that changes only docs/ holds its step too", async () => {
    const r = await pass([T(1)], { prs: [{ ...jobPr, files: [{ path: 'docs/a.md' }] }] });
    assert.deepEqual(r.started, []);
    assert.match(r.wait, /PR #582/);
  });

  it('any open PR that names the step holds it: docs only, on any branch, by its title or its branch', async () => {
    const docs = { number: 90, files: [{ path: 'docs/a.md' }] };
    for (const pr of [
      { ...docs, title: 'docs(F-001-T01): the invented notes', headRefName: 'docs/notes' },
      { ...docs, title: 'Invented notes', headRefName: 'docs/f-001-t01-notes' },
      { ...docs, title: 'Records: alpha:F-001-T01 ready', headRefName: 'records' },
    ]) {
      const r = await pass([T(1)], { prs: [pr] });
      assert.deepEqual(r.started, [], pr.title);
      assert.match(r.wait, /F-001-T01 is already in PR #90/);
    }
  });

  it("a title that names another repository's step of the same ID holds nothing here", async () => {
    const pr = { ...jobPr, title: 'Adopt beta:F-001-T01 here', headRefName: 'feat/adopt' };
    assert.deepEqual((await pass([T(1)], { prs: [pr] })).started, [T(1)]);
  });

  it('a read that times out says so in plain words, in en and it, never the command', async () => {
    const slow = (repo: string) =>
      readTaken(repo, async (args) => {
        if (args[0] === 'pr') return '[]';
        throw Object.assign(new Error(`Command failed: gh ${args.join(' ')}`), { killed: true, stderr: '' });
      });
    const en = await pass([T(1)], {}, 'en', slow);
    assert.deepEqual(en.started, []);
    assert.match(en.wait, /alpha.*GitHub did not answer in time/);
    assert.doesNotMatch(en.wait, /gh api|Command failed/);
    const it = await pass([T(1)], {}, 'it', slow);
    assert.deepEqual(it.started, []);
    assert.match(it.wait, /alpha.*GitHub non ha risposto in tempo/);
  });

  it('a step claimed since the index was built is not started: the queue takes the next step', async () => {
    const r = await pass([T(1), T(2)], { claims: [claim('F-001-T01')] });
    assert.deepEqual(r.started, [T(2)]);
  });

  it('a claimed step alone starts nothing and names who holds it', async () => {
    const r = await pass([T(1)], { claims: [claim('F-001-T01')] });
    assert.deepEqual(r.started, []);
    assert.match(r.wait, /F-001-T01 is claimed by agent-a/);
    assert.ok(r.causes.includes('claimed'));
  });

  it('a claim that cannot be read is unknown ownership: nothing starts, and the queue says why', async () => {
    const r = await pass([T(1)], { claims: 'down' });
    assert.deepEqual(r.started, []);
    assert.match(r.wait, /alpha.*HTTP 502/);
  });

  it("a released or expired claim, another step's PR, or no claims branch holds nothing", async () => {
    const other = { ...jobPr, title: 'F-001-T011: other', headRefName: 'coding/f-001-t011-d6bb9458' };
    const past = [claim('F-001-T01', { state: 'released' }), claim('F-001-T01', { expires: Date.now() - 1000 })];
    assert.deepEqual((await pass([T(1)], { prs: [other], claims: past })).started, [T(1)]);
    assert.deepEqual((await pass([T(1)], {})).started, [T(1)]);
  });

  // project-harness#704 (2026-12-23): its title named B-224 and its branch no step, and a queue did B-224-T01 again.
  const unnamed = { number: 704, title: 'F-001: an invented fix', headRefName: 'fix/f-001-invented' };
  const own = { path: 'docs/work/tasks/F-001-T01.json' };

  it("B-516-T06: an open PR that changes the step's own file and code holds it, whatever its title", async () => {
    for (const pr of [
      { ...unnamed, files: [own, { path: 'src/a.ts' }] },
      { ...unnamed, title: 'Merge train: #1, #2', headRefName: 'train/1-2', files: [own, { path: 'tools/a.mjs' }] },
    ]) {
      const r = await pass([T(1), T(2)], { prs: [pr] });
      assert.deepEqual(r.started, [T(2)], pr.title);
    }
    const alone = await pass([T(1)], { prs: [{ ...unnamed, files: [own, { path: 'src/a.ts' }] }] });
    assert.deepEqual(alone.started, []);
    assert.match(alone.wait, /F-001-T01 is already in PR #704/);
  });

  it("B-516-T06: a PR that only records the step, or changes another step's file, does not hold it", async () => {
    for (const files of [
      [own, { path: 'docs/work/records/F-001.md' }],
      [{ path: 'docs/work/tasks/F-001-T011.json' }, { path: 'src/a.ts' }],
      [{ path: 'docs/notes/docs/work/tasks/F-001-T01.json' }, { path: 'src/a.ts' }],
    ])
      assert.deepEqual((await pass([T(1)], { prs: [{ ...unnamed, files }] })).started, [T(1)]);
  });

  // GitHub gives the first 100 files of a PR, by path, and how many there are.
  it('B-516-T06: a file list cut before the step file starts nothing and says so, in en and it', async () => {
    const files = Array.from({ length: 100 }, (_, i) => ({ path: `docs/a/${String(i).padStart(3, '0')}.md` }));
    const cut = { ...unnamed, files, changedFiles: 101 };
    const en = await pass([T(1)], { prs: [cut] });
    assert.deepEqual(en.started, []);
    assert.match(en.wait, /F-001-T01.*PR #704.*more files than GitHub lists/);
    const it = await pass([T(1)], { prs: [cut] }, 'it');
    assert.deepEqual(it.started, []);
    assert.match(it.wait, /F-001-T01.*PR #704.*più file di quanti GitHub ne elenca/);
  });

  it('B-516-T06: a step a cut file list leaves uncertain gives way to the next, and is named when none can start', async () => {
    const docs = Array.from({ length: 99 }, (_, i) => ({ path: `docs/a/${String(i).padStart(3, '0')}.md` }));
    // By path the list ends after F-001-T01's file and before F-001-T02's.
    const cut = { ...unnamed, files: [...docs, { path: 'docs/work/tasks/F-001-T015.json' }], changedFiles: 101 };
    assert.deepEqual((await pass([T(2), T(1)], { prs: [cut] })).started, [T(1)]);
    const none = await pass([T(2), T(1)], { prs: [cut, jobPr] });
    assert.deepEqual(none.started, []);
    assert.match(none.wait, /F-001-T02.*PR #704.*more files than GitHub lists/);
  });

  it('B-516-T06: a file list cut after the place of the step file is enough', async () => {
    const files = Array.from({ length: 99 }, (_, i) => ({ path: `src/${String(i).padStart(3, '0')}.ts` }));
    const free = { ...unnamed, files: [{ path: 'docs/a.md' }, ...files], changedFiles: 300 };
    assert.deepEqual((await pass([T(1)], { prs: [free] })).started, [T(1)]);
    const held = await pass([T(1)], { prs: [{ ...unnamed, files: [own, ...files], changedFiles: 300 }] });
    assert.match(held.wait, /F-001-T01 is already in PR #704/);
  });

  it('B-516-T06: a cut list that shows only docs, the step file among them, holds the step', async () => {
    const files = Array.from({ length: 99 }, (_, i) => ({ path: `docs/a/${String(i).padStart(3, '0')}.md` }));
    const r = await pass([T(1)], { prs: [{ ...unnamed, files: [...files, own], changedFiles: 101 }] });
    assert.match(r.wait, /F-001-T01 is already in PR #704/);
  });

  // The queue's own limit of ready PRs (10) holds it long before; these run with that limit raised.
  const others = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ ...jobPr, number: 3000 - i, title: `Invented ${i}`, headRefName: 'x' }));

  it('B-516-T04: a step only the 51st open PR names is not started', async () => {
    const r = await pass([T(1)], { prs: [...others(50), jobPr] }, 'en', undefined, 1000);
    assert.deepEqual(r.started, []);
    assert.match(r.wait, /F-001-T01 is already in PR #582/);
  });

  it('B-516-T04: a list cut at 200 starts nothing there, and the queue says that it was cut, in en and it', async () => {
    const en = await pass([T(1)], { prs: others(201) }, 'en', undefined, 1000);
    assert.deepEqual(en.started, []);
    assert.match(en.wait, /alpha has more than 200 open PRs and the list was cut/);
    assert.doesNotMatch(en.wait, /cannot be read|could not be asked/);
    const it = await pass([T(1)], { prs: others(201) }, 'it', undefined, 1000);
    assert.deepEqual(it.started, []);
    assert.match(it.wait, /alpha ha più di 200 PR aperte e l.elenco è tagliato/);
    assert.doesNotMatch(it.wait, /non si leggono/);
  });

  // 2026-12-28: seven seconds after a PR merged, the index still had its step as planned and the PR was no longer open.
  it('B-638: a step main already has as finished is not started again: the queue takes the next step', async () => {
    for (const status of ['implemented', 'verified', 'closed']) {
      const r = await pass([T(1), T(2)], { main: { 'F-001-T01': status, 'F-001-T02': 'planned' } });
      assert.deepEqual(r.started, [T(2)], status);
    }
  });

  it('B-638: a claim that ended does not hide what main says', async () => {
    const claims = [claim('F-001-T01', { expires: Date.now() - 1000 })];
    assert.deepEqual((await pass([T(1)], { claims, main: { 'F-001-T01': 'implemented' } })).started, []);
  });

  it('B-638: with no other step it starts nothing and says why, in en and it', async () => {
    const main = { 'F-001-T01': 'implemented' };
    const en = await pass([T(1)], { main });
    assert.deepEqual(en.started, []);
    assert.match(en.wait, /F-001-T01 is already implemented on main/);
    const it = await pass([T(1)], { main }, 'it');
    assert.deepEqual(it.started, []);
    assert.match(it.wait, /F-001-T01 su main è già «implemented»/);
  });

  it('B-638: a step that main has as open work, or does not have yet, starts', async () => {
    const open: Record<string, string>[] = [{ 'F-001-T01': 'planned' }, { 'F-001-T01': 'ready' }, {}];
    for (const main of open) assert.deepEqual((await pass([T(1)], { main })).started, [T(1)]);
  });

  it('B-638: when main cannot be read nothing starts, and the queue says why', async () => {
    const r = await pass([T(1), T(2)], { main: { 'F-001-T01': 'down', 'F-001-T02': 'planned' } });
    assert.deepEqual(r.started, []);
    assert.match(r.wait, /alpha cannot be read.*HTTP 502/);
  });

  it('F-256-T18: GitHub not read is a wait of its own: an update made meanwhile is not called broken', async () => {
    for (const github of [{ claims: 'down' }, { main: { 'F-001-T01': 'down' } }] as Github[]) {
      const r = await pass([T(1)], github);
      assert.deepEqual([r.started, r.causes], [[], ['github-unread']]);
      const before = { steps: { alpha: 1 }, moving: 1, idle: 0 };
      assert.deepEqual(await lookAfter(pages(r.causes, 26), before), []);
    }
    const cut = await pass([T(1)], { prs: others(201) }, 'en', undefined, 1000);
    assert.deepEqual(cut.causes, ['pr-limit'], 'a list that was cut ends only when fewer are open');
    // An error of NERV's own is no silence of GitHub.
    const broken = await pass([T(1)], {}, 'en', async () => Promise.reject(new TypeError('invented')));
    assert.deepEqual([broken.started, broken.causes], [[], ['other']]);
    assert.ok(broken.wait);
    // A step in doubt waits for the pull request or the index, neither of which an update touched.
    const files = Array.from({ length: 100 }, (_, i) => ({ path: `docs/a/${String(i).padStart(3, '0')}.md` }));
    const doubt = await pass([T(1)], { prs: [{ ...unnamed, files, changedFiles: 101 }] });
    assert.deepEqual(doubt.causes, ['in-pr']);
    assert.deepEqual((await pass([T(1)], { main: { 'F-001-T01': 'implemented' } })).causes, ['not-ready']);
  });

  it('B-638: main is not asked for a step an open PR holds, so its failed read does not hold the next step', async () => {
    const r = await pass([T(1), T(2)], { prs: [jobPr], main: { 'F-001-T01': 'down', 'F-001-T02': 'planned' } });
    assert.deepEqual(r.started, [T(2)]);
  });

  it('B-638: a read of main that failed once is asked again at the next round, by itself', async () => {
    let asked = 0;
    const once = async () => ({
      prs: [],
      claims: new Map(),
      onMain: async () => {
        if (!asked++) throw new TakenUnread('gh: Bad Gateway (HTTP 502)');
        return 'planned';
      },
    });
    assert.deepEqual((await pass([T(1)], {}, 'en', once, undefined, 2)).started, [T(1)]);
    assert.equal(asked, 2);
  });

  it("B-638: a step file on main that is no JSON does not stop the queue: the index's word stands", async () => {
    assert.deepEqual((await pass([T(1)], { main: { 'F-001-T01': 'broken' } })).started, [T(1)]);
  });

  it('B-638: a verify-and-close step starts while main has it as implemented, not once it is closed', async () => {
    const implemented = { ...node(T(1)), status: 'implemented' };
    const on = (status: string) =>
      unsureStart([implemented], T(1), { prs: [], claims: new Map(), onMain: async () => status }, () => '', 'en');
    assert.equal(await on('implemented'), null);
    assert.match((await on('closed'))!, /F-001-T01 is already closed on main/);
  });
});
