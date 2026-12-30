// F-256-T13: each finding of the keepers gets one outcome with a proof, and a repair is a step of the queues. Invented projects.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { KeeperStore, type Found, type Reading } from '../src/keeper.ts';
import type { FindingKind } from '../src/keeper-duties.ts';
import { readAnswer } from '../src/keeper-answer.ts';
import { REPAIRS_AT_ONCE } from '../src/keeper-repair.ts';
import { KeeperRound, proofOnMain, type RoundDeps } from '../src/keeper-round.ts';
import { QueueStore } from '../src/queue-store.ts';
import { stepPrompt, parseStartBatchCard, QUEUE_PROMPT } from '../src/queue-start.ts';
import type { WorkGraphNode } from '../src/live-index.ts';
import { rulesClones } from './fixtures/rules-clones.ts';
import { unlistedRepos, unownedSettings } from '../src/solution-look.ts';

const at = (iso: string) => new Date(iso);
const NIGHT = '2030-03-10T01:00:00Z';
const ALL = ['alpha', 'beta', 'gamma', 'delta', 'nerv', 'project-harness'];
const one = (what: string, subject = 'x'): Found => ({ subject, what, clears: 'It is right.' });

function setup(over: Partial<RoundDeps> = {}) {
  const db = new DatabaseSync(':memory:');
  const found = new KeeperStore(db);
  const told: string[] = [];
  const asked: string[] = [];
  const deps: RoundDeps = {
    graph: async () => ({ nodes: [], projects: ['alpha'] }),
    proof: async () => 'what the proof holds',
    read: async ({ prompt }) => (asked.push(prompt), { model: 'small-local', text: 'CONFIRM It is so.' }),
    merged: async () => true,
    solution: { repositories: async () => ({ names: [] }), settings: async () => ({ names: [] }) },
    tell: async (message) => void told.push(message),
    timeZone: () => 'UTC',
    language: () => 'en',
    ...over,
  };
  const round = new KeeperRound(db, deps);
  const queues = new QueueStore(db);
  const look = (project: string, kind: FindingKind, reading: Found[] | Reading, iso = NIGHT) =>
    found.keep(project, { [kind]: Array.isArray(reading) ? { found: reading } : reading }, at(iso));
  const offered = () => round.repairs.nodes(ALL).filter((n) => n.state !== 'done');
  /** A queue of its own takes what is offered, and its job ends so. */
  let queue = 0;
  const work = (step: string, end: Parameters<QueueStore['progress']>[2] | 'failed', iso: string, model = 'big') => {
    const batch = queues.freeze(++queue, [step], at(iso));
    db.prepare(
      'INSERT INTO queue_jobs(queue,batch,step,job_id,runner,model,state,round,started,ended,cause) VALUES(?,?,?,?,?,?,?,1,?,?,?)',
    ).run(
      queue,
      batch.batch,
      step,
      `job-${queue}`,
      'claude',
      model,
      end === 'failed' ? 'failed' : 'ended',
      iso,
      iso,
      end === 'failed' ? 'crash' : null,
    );
    queues.progress(queue, step, end === 'failed' ? { state: 'skipped', note: 'crashed' } : end, at(iso));
  };
  const outcome = (project = 'alpha') => round.repairs.outcomes().filter((o) => o.project === project);
  return {
    db,
    found,
    round,
    queues,
    look,
    offered,
    work,
    outcome,
    told,
    asked,
    tick: (iso: string) => round.tick(at(iso)),
  };
}

test('F-256-T13: a day without findings asks no model, starts nothing and says nothing', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', []);
  await s.tick('2030-03-10T10:00:00Z');
  assert.deepEqual([s.offered(), s.asked, s.told], [[], [], []]);
});

test('F-256-T13: a finding becomes a step of the queues, and is repaired only when a later look no longer has it', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  const [node] = s.offered();
  assert.equal(node!.id, 'alpha:K-001-T01');
  assert.match(s.round.repairs.note(node!.id)!, /CI on main is red/);
  s.work(node!.id, { state: 'done', pr: 7 }, '2030-03-10T02:00:00Z');
  await s.tick('2030-03-10T02:10:00Z');
  // The job says it is done: nobody has seen it yet.
  assert.deepEqual([s.outcome()[0]!.outcome, s.outcome()[0]!.cleared, s.offered()], ['repair', null, []]);
  s.look('alpha', 'main-ci', { unread: 'Nobody answered.' }, '2030-03-10T03:00:00Z');
  await s.tick('2030-03-10T09:10:00Z');
  assert.equal(s.outcome()[0]!.cleared, null);
  assert.deepEqual(s.told, []);
  s.look('alpha', 'main-ci', [], '2030-03-10T10:00:00Z');
  await s.tick('2030-03-10T10:05:00Z');
  assert.equal(s.outcome()[0]!.cleared, '2030-03-10T10:00:00.000Z');
  assert.match(s.told[0]!, /Repaired:\n- alpha: CI on main is red/);
  await s.tick('2030-03-11T10:05:00Z');
  assert.equal(s.told.length, 1);
});

test('F-256-T13: a finding that goes before its repair ended is not called repaired', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  s.look('alpha', 'main-ci', [], '2030-03-10T10:00:00Z');
  await s.tick('2030-03-10T10:05:00Z');
  assert.equal(s.outcome()[0]!.outcome, 'by-itself');
  assert.deepEqual([s.told, s.offered()], [[], []]);
});

test('F-256-T13: the same finding in two projects is one repair, in the harness; another cause stays in its project', async () => {
  const s = setup();
  for (const [p, n] of [
    ['alpha', 88],
    ['beta', 87],
  ] as const)
    s.look(p, 'rules-open', [one(`${n} instructions with no check.`, 'rules')]);
  for (const p of ['alpha', 'beta']) s.look(p, 'security-alerts', [one('Security alerts are open.', 'alerts')]);
  await s.tick(NIGHT);
  const repairs = s.round.repairs.repairs();
  assert.deepEqual(repairs.map((r) => `${r.kind} ${r.repo}`).sort(), [
    'rules-open project-harness',
    'security-alerts alpha',
    'security-alerts beta',
  ]);
});

test('F-256-T13: a repair nobody began moves to the harness when a second project has the same finding', async () => {
  const s = setup();
  s.look('alpha', 'checks-off', [one('Off: the audit check.')]);
  await s.tick(NIGHT);
  assert.equal(s.offered()[0]!.repo, 'alpha');
  s.look('beta', 'checks-off', [one('Off: the audit check.')]);
  await s.tick(NIGHT);
  assert.deepEqual(
    s.offered().map((n) => n.repo),
    ['project-harness'],
  );
});

test('F-256-T13: what clears by itself gets its time before a job starts', async () => {
  const s = setup();
  s.look('alpha', 'folders-left', [one('2 folders.')]);
  await s.tick(NIGHT);
  assert.deepEqual([s.outcome()[0]!.outcome, s.offered()], ['by-itself', []]);
  s.look('alpha', 'folders-left', [one('3 folders.')], '2030-03-12T02:00:00Z');
  await s.tick('2030-03-12T02:00:00Z');
  // The sweep is NERV's, so the repair is there.
  assert.deepEqual(
    s.offered().map((n) => n.id),
    ['nerv:K-001-T01'],
  );
});

test('F-256-T13: a few repairs at once, one a project, the worst first; none where NERV may not work', async () => {
  const s = setup();
  for (const p of ['alpha', 'beta', 'gamma', 'delta', 'elsewhere']) s.look(p, 'coverage', [one('Not measured.')]);
  s.look('delta', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  const nodes = s.offered();
  assert.equal(nodes.length, REPAIRS_AT_ONCE);
  assert.match(nodes[0]!.title, /red/);
  assert.equal(new Set(nodes.map((n) => n.repo)).size, nodes.length);
  assert.ok(!nodes.some((n) => n.repo === 'elsewhere'));
});

test('F-256-T13: a repair that failed twice stops, is told once and starts no third time', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  s.work('alpha:K-001-T01', { state: 'done', pr: 7 }, '2030-03-10T02:00:00Z');
  await s.tick('2030-03-10T02:10:00Z');
  s.look('alpha', 'main-ci', [one('CI on main is red.')], '2030-03-13T03:00:00Z');
  await s.tick('2030-03-13T03:00:00Z');
  assert.deepEqual(
    s.offered().map((n) => n.id),
    ['alpha:K-001-T02'],
  );
  s.work('alpha:K-001-T02', 'failed', '2030-03-13T04:00:00Z');
  await s.tick('2030-03-13T10:00:00Z');
  assert.deepEqual([s.outcome()[0]!.outcome, s.offered()], ['stopped', []]);
  assert.match(s.told[0]!, /Tried twice and stopped:\n- alpha/);
  await s.tick('2030-03-14T10:00:00Z');
  assert.deepEqual([s.told.length, s.offered()], [1, []]);
});

test('F-256-T13: a job that never had its chance is no failed repair', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  s.queues.freeze(1, ['alpha:K-001-T01'], at(NIGHT));
  for (const n of [1, 2])
    s.db
      .prepare(
        "INSERT INTO queue_jobs(queue,batch,step,job_id,runner,model,state,round,started,ended,cause) VALUES(1,1,'alpha:K-001-T01',?,'claude','big','failed',1,?,?,'quota')",
      )
      .run(`limit-${n}`, NIGHT, NIGHT);
  await s.tick('2030-03-10T03:00:00Z');
  assert.equal(s.outcome()[0]!.outcome, 'repair');
});

test('F-256-T13: "nothing" and "declined" count only with a proof on main and a yes from another model', async () => {
  const nothing = 'outcome: nothing | proof: docs/page.md | why: The page says so.';
  const run = async (over: Partial<RoundDeps>, note = nothing, model = 'big') => {
    const s = setup(over);
    s.look('alpha', 'coverage', [one('Not measured.')]);
    await s.tick(NIGHT);
    s.work('alpha:K-001-T01', { state: 'skipped', note }, '2030-03-10T02:00:00Z', model);
    await s.tick('2030-03-10T03:00:00Z');
    return s;
  };
  const yes = await run({});
  const [o] = yes.outcome();
  assert.deepEqual([o!.outcome, o!.proof, o!.author, o!.reader], ['nothing', 'docs/page.md', 'big', 'small-local']);
  assert.match(yes.asked[0]!, /what the proof holds/);
  const again = (s: Awaited<ReturnType<typeof run>>) => [s.outcome()[0]!.outcome, s.offered()[0]?.id];
  const second = ['repair', 'alpha:K-001-T02'];
  assert.deepEqual(again(await run({ proof: async () => null })), second);
  assert.deepEqual(
    again(await run({ read: async () => ({ model: 'small-local', text: 'REFUSE Not shown.' }) })),
    second,
  );
  assert.deepEqual(again(await run({}, nothing, 'small-local')), second);
  assert.deepEqual(again(await run({}, 'I think it is fine.')), second);
  // A reader that does not answer confirms nothing and refuses nothing.
  const silent = await run({ read: async () => Promise.reject(new Error('asleep')) });
  assert.deepEqual(again(silent), ['repair', undefined]);
});

test('F-256-T13: a step stands as an outcome only while it is open', async () => {
  const only = (state: string, status: string) => ({
    nodes: [{ id: 'alpha:F-001-T01', repo: 'alpha', state, status } as WorkGraphNode],
    projects: ['alpha'],
  });
  let graph: ReturnType<typeof only> | null = only('available', 'planned');
  const s = setup({ graph: async () => graph });
  s.look('alpha', 'coverage', [one('Not measured.')]);
  await s.tick(NIGHT);
  s.work('alpha:K-001-T01', { state: 'skipped', note: 'outcome: step | proof: alpha:F-001-T01' }, NIGHT);
  await s.tick(NIGHT);
  assert.deepEqual([s.outcome()[0]!.outcome, s.outcome()[0]!.proof], ['step', 'alpha:F-001-T01']);
  graph = null;
  await s.tick('2030-03-10T03:00:00Z');
  assert.equal(s.outcome()[0]!.outcome, 'step');
  graph = only('done', 'closed');
  await s.tick('2030-03-10T04:00:00Z');
  assert.deepEqual([s.outcome()[0]!.outcome, s.offered().length], ['repair', 1]);
});

test('F-256-T13: only money, taste and risk reach the owner, each question once, in one message a day', async () => {
  const s = setup();
  for (const p of ['alpha', 'beta']) s.look(p, 'late-reviews', [one('Late.')]);
  await s.tick(NIGHT);
  const ask = (q: string) => ({ state: 'skipped' as const, note: `outcome: owner | matter: money | question: ${q}` });
  s.work('alpha:K-001-T01', ask('May it cost 5 dollars?'), NIGHT);
  await s.tick('2030-03-10T08:00:00Z');
  assert.deepEqual(s.told, []);
  await s.tick('2030-03-10T09:30:00Z');
  assert.match(s.told[0]!, /For you to decide:\n- \(money\) May it cost 5 dollars\?/);
  s.work('beta:K-002-T01', ask('May it cost 9 dollars?'), '2030-03-10T10:00:00Z');
  await s.tick('2030-03-10T10:30:00Z');
  assert.equal(s.told.length, 1);
  await s.tick('2030-03-11T09:30:00Z');
  await s.tick('2030-03-12T09:30:00Z');
  assert.equal(s.told.length, 2);
  assert.match(s.told[1]!, /9 dollars/);
  assert.doesNotMatch(s.told[1]!, /5 dollars/);
});

test('F-256-T13: a message that did not go out is sent again', async () => {
  let down = true;
  const sent: string[] = [];
  const s = setup({ tell: async (m) => (down ? Promise.reject(new Error('down')) : void sent.push(m)) });
  s.look('alpha', 'late-reviews', [one('Late.')]);
  await s.tick(NIGHT);
  s.work('alpha:K-001-T01', { state: 'skipped', note: 'outcome: owner | matter: risk | question: May it go?' }, NIGHT);
  await assert.rejects(s.tick('2030-03-10T09:30:00Z'), /down/);
  down = false;
  await s.tick('2030-03-10T09:35:00Z');
  assert.equal(sent.length, 1);
});

test('F-256-T13: a pull request that was replaced is asked about once the new one is merged', async () => {
  let merged = false;
  const s = setup({ merged: async () => merged });
  s.look('alpha', 'idle-prs', [one('Pull request #4 has not moved.', '#4')]);
  await s.tick(NIGHT);
  s.work('alpha:K-001-T01', { state: 'done', pr: 9 }, NIGHT);
  await s.tick('2030-03-10T03:00:00Z');
  assert.equal(s.outcome()[0]!.outcome, 'repair');
  merged = true;
  await s.tick('2030-03-10T04:00:00Z');
  assert.deepEqual([s.outcome()[0]!.outcome, s.outcome()[0]!.proof], ['owner', 'risk']);
  assert.match(s.outcome()[0]!.why!, /#4 is replaced by #9/);
});

test('F-256-T13: a queue that still holds a repair that is over reads it as done', async () => {
  const s = setup();
  s.look('alpha', 'main-ci', [one('CI on main is red.')]);
  await s.tick(NIGHT);
  s.queues.freeze(1, ['alpha:K-001-T01'], at(NIGHT));
  assert.equal(s.offered().length, 1);
  s.look('alpha', 'main-ci', [], '2030-03-10T02:00:00Z');
  await s.tick('2030-03-10T02:00:00Z');
  assert.deepEqual(
    s.round.repairs.nodes(ALL).map((n) => [n.id, n.state]),
    [['alpha:K-001-T01', 'done']],
  );
});

test('F-256-T13: the queues freeze a repair before the other steps, and its note fits a start card', async () => {
  const s = setup();
  for (let i = 0; i < 9; i++)
    s.look(
      'alpha',
      'waits-on-done',
      [...Array(9).keys()].map((n) => one('w '.repeat(200), `s${n}`)),
    );
  await s.tick(NIGHT);
  const other = { ...s.offered()[0]!, id: 'beta:F-001-T01', repo: 'beta', stepId: 'F-001-T01', placement: 0 };
  const next = s.queues.next(1, [other, ...s.offered()], at(NIGHT));
  assert.equal(next.batch!.steps[0]!.step, 'alpha:K-001-T01');
  const step = {
    step: 'alpha:K-001-T01',
    repo: 'alpha',
    runner: 'claude',
    model: 'default',
    note: s.round.repairs.note('alpha:K-001-T01')!,
  };
  const card = parseStartBatchCard({ queue: 1, batch: 1, frozen: NIGHT, template: QUEUE_PROMPT, steps: [step] });
  assert.match(stepPrompt(card, card.steps[0]!), /no step of the backlog/);
});

test('F-256-T13: an answer without its proof, matter or question is none', () => {
  for (const note of [
    null,
    'skipped',
    'outcome: nothing | why: fine',
    'outcome: declined | proof: a.md',
    'outcome: step | proof: soon',
    'outcome: owner | matter: time | question: When?',
    `outcome: owner | matter: risk | question: ${'x'.repeat(300)}`,
  ])
    assert.equal(readAnswer(note), null, String(note));
  assert.deepEqual(readAnswer('Read it. Outcome: declined | proof: a.md | why: Out of date.'), {
    outcome: 'declined',
    proof: 'a.md',
    why: 'Out of date.',
  });
});

test('F-256-T13: the look for the solution names repositories and settings of no project, and each is told once', async () => {
  const now = at('2030-03-10T09:30:00Z');
  const repo = (name: string, more = {}) => ({
    name,
    pushedAt: '2030-03-01T00:00:00Z',
    isArchived: false,
    isFork: false,
    ...more,
  });
  const list = [
    repo('Alpha'),
    repo('stray'),
    repo('old', { pushedAt: '2028-01-01T00:00:00Z' }),
    repo('kept', { isArchived: true }),
    repo('copy', { isFork: true }),
  ];
  assert.deepEqual(unlistedRepos(list, ['alpha'], now), { names: ['stray'] });
  assert.ok('unread' in unlistedRepos({ message: 'no' }, [], now));
  assert.deepEqual(
    unownedSettings(
      {
        allowed: ['alpha', 'gone'],
        agents: [
          'com.voidbrain.alpha-mcp.plist',
          'com.voidbrain.lost.plist',
          'com.other.thing.plist',
          'io.nerv.agent.plist',
        ],
        assistant: {
          hooks: {
            PreToolUse: [{ hooks: [{ command: 'node ~/.alpha-app/guard.mjs' }] }],
            SessionEnd: [{ hooks: [{ command: 'say done' }] }],
          },
          theme: 'dark',
        },
      },
      ['alpha'],
    ),
    ['com.voidbrain.lost.plist', 'config.json: gone', '~/.claude/settings.json: SessionEnd'],
  );
  let asked = 0;
  let graph: { nodes: WorkGraphNode[]; projects: string[] } | null = null;
  const lists: (readonly string[])[] = [];
  const s = setup({
    graph: async () => graph,
    solution: {
      repositories: async (projects) => (asked++, lists.push(projects), { names: ['stray'] }),
      settings: async () => ({ unread: 'closed' }),
    },
  });
  // The keepers looked at one project so far; the list is the live index's, and without it nothing is looked for.
  s.look('alpha', 'main-ci', []);
  await s.tick('2030-03-10T09:20:00Z');
  assert.equal(asked, 0);
  graph = { nodes: [], projects: ['alpha', 'beta'] };
  for (const iso of ['2030-03-10T09:30:00Z', '2030-03-10T09:35:00Z', '2030-03-11T09:30:00Z']) await s.tick(iso);
  assert.equal(asked, 2);
  assert.deepEqual(lists[0], ['alpha', 'beta']);
  assert.equal(s.told.length, 1);
  assert.match(s.told[0]!, /on no project list: stray\./);
});

test('F-256-T13: a proof is a file, a line or a commit of the project’s main, and nothing else', async () => {
  const c = rulesClones();
  try {
    const long = [...Array(500).keys()].map((n) => `line ${n + 1}`).join('\n');
    const commit = c.commit('alpha', { 'docs/page.md': 'It is so.', 'long.txt': long });
    const shown = (proof: string) => proofOnMain(c.clones, 'alpha', proof);
    assert.equal(await shown('docs/page.md'), 'It is so.');
    assert.match((await shown('long.txt:400'))!, /line 400\n/);
    assert.ok((await shown('long.txt:400'))!.length < 1_000);
    assert.match((await shown(commit))!, /docs\/page\.md/);
    for (const none of ['docs/other.md', 'long.txt:900', '../../x', '--output=x', '0'.repeat(40), 'I looked'])
      assert.equal(await shown(none), null, none);
    await assert.rejects(proofOnMain(c.clones, 'nowhere', 'docs/page.md'), /cannot be read/);
  } finally {
    c.close();
  }
});
