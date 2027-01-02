// B-649: a run on main whose jobs no machine took did not run: it is said so, started again once, and is never red or
// green. Only a job that ran and failed asks for a repair. Invented projects; the answers have GitHub's own shape.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { evidenceOf } from '../src/keeper-evidence.ts';
import { keeperReaders } from '../src/keeper-readers.ts';
import type { Reading } from '../src/keeper.ts';
import { inItalian } from '../src/notice-italian.ts';
import { keeperWorld, NIGHT, one } from './fixtures/keeper-round.ts';

const NOW = '2030-03-10T12:00:00.000Z';
type Job = { conclusion: string; runner_id: number; steps: object[] };
const NOBODY: Job = { conclusion: 'cancelled', runner_id: 0, steps: [] };
const PASSED: Job = { conclusion: 'success', runner_id: 4, steps: [{ name: 'test' }] };
const FAILED: Job = { conclusion: 'failure', runner_id: 4, steps: [{ name: 'test' }] };

interface Run {
  id: number;
  name?: string;
  conclusion?: string;
  jobs?: Job[];
  attempt?: number;
  /** The jobs of its earlier attempts, the first one first; without it they were as those of the newest. */
  before?: Job[][];
  sha?: string;
}
/** GitHub with these runs of main, the newest first; `sent` is what was started again. */
function github(runs: Run[], refuse = false) {
  const sent: string[] = [];
  const gh = async (args: string[]) => {
    const said = args.join(' ');
    if (said.startsWith('run list'))
      return JSON.stringify(
        runs.map((r) => ({
          databaseId: r.id,
          workflowName: r.name ?? 'Mac',
          conclusion: r.conclusion ?? '',
          status: r.conclusion ? 'completed' : 'queued',
          headSha: (r.sha ?? 'a').repeat(40),
          event: 'push',
          attempt: r.attempt ?? 1,
        })),
      );
    if (said.includes('POST')) {
      sent.push(said);
      if (refuse) throw new Error('HTTP 403');
      return '';
    }
    const earlier = /\/runs\/(\d+)\/attempts\/(\d+)\/jobs/.exec(said);
    const run = runs.find((r) => said.includes(`/runs/${r.id}/`));
    const jobs = earlier ? (run?.before?.[Number(earlier[2]) - 1] ?? run?.jobs) : run?.jobs;
    if (jobs) return JSON.stringify({ total_count: jobs.length, jobs });
    if (said.includes('pulls?')) return '[]';
    if (said.startsWith('run view')) return 'TypeError: the oven is off';
    throw new Error(`not expected: ${said}`);
  };
  return { gh, sent };
}
/** The keeper's look at main of a project whose CI the live index calls `state`. */
async function look(
  gh: (args: string[]) => Promise<string>,
  state: 'overdue' | 'fine' = 'overdue',
  { failing = ['Mac'], evidence = null as string | null, db = new DatabaseSync(':memory:') } = {},
): Promise<Reading> {
  const ci = { kind: 'ci', last: '2030-03-10', next: null, state, evidence, failing };
  const alpha = { repo: 'alpha', harnessVersion: '3.1.0', lastAudit: null, reviews: [], readAt: NOW, activities: [ci] };
  const readers = keeperReaders({
    index: {
      liveIndexHealth: async () => ({ state: 'ready', projects: [alpha] }),
      liveIndexGaps: async () => ({ state: 'ready', gaps: [], notServed: [] }),
    },
    folders: () => [],
    known: () => ['alpha'],
    clones: '/nowhere',
    gh,
    db: () => db,
    now: () => new Date(NOW),
  });
  await readers.projects();
  return (await readers.look('alpha', { night: false }))['main-ci']!;
}
const why = (r: Reading) => ('unread' in r ? r.unread : assert.fail(`it was judged: ${JSON.stringify(r)}`));
const red = (r: Reading) => assert.deepEqual('found' in r && r.found.map((f) => f.what), ['CI on main is red.']);
const OLD = { id: 1, conclusion: 'success' };

test('B-649: a run that no machine took is said not to have run, and is started again once', async () => {
  const first = github([{ id: 2, conclusion: 'failure', jobs: [NOBODY] }, OLD]);
  const said = why(await look(first.gh));
  assert.equal(said, 'Mac did not run on main at aaaaaaa: no machine took it. NERV starts it again once.');
  assert.deepEqual(first.sent, ['api -X POST repos/voidbrain/alpha/actions/runs/2/rerun-failed-jobs']);

  const again = github([{ id: 2, conclusion: 'failure', jobs: [NOBODY], attempt: 2 }, OLD]);
  const twice = why(await look(again.gh));
  assert.match(twice, /did not run .*It was started again once already\.$/);
  assert.deepEqual(again.sent, []);
  for (const words of [said, twice]) assert.doesNotMatch(inItalian(words), /\b(run|machine|once)\b/);
});

test('B-649: an older run is not started again while a newer one waits, which it could push out', async () => {
  const { gh, sent } = github([{ id: 3, sha: 'b' }, { id: 2, conclusion: 'failure', jobs: [NOBODY] }, OLD]);
  assert.match(why(await look(gh)), /did not run .*A newer run waits\.$/);
  assert.deepEqual(sent, []);
});

test('B-649: a refused start is said, and jobs that passed beside the one nobody took change nothing', async () => {
  const { gh } = github([{ id: 2, conclusion: 'failure', jobs: [PASSED, NOBODY] }, OLD], true);
  assert.match(why(await look(gh)), /did not run .*NERV could not start it again: HTTP 403\.$/);
});

test('B-649: what really failed stays red, also behind a run that did not run', async () => {
  const worlds: Run[][] = [
    [{ id: 2, conclusion: 'failure', jobs: [FAILED, NOBODY] }, OLD],
    [
      { id: 2, conclusion: 'failure', jobs: [NOBODY] },
      { id: 1, conclusion: 'failure', jobs: [FAILED] },
    ],
    [
      { id: 2, conclusion: 'failure', jobs: [NOBODY] },
      { id: 1, name: 'Build', conclusion: 'failure', jobs: [FAILED] },
    ],
    // A workflow file that GitHub cannot read has no job at all, and one stopped in the middle had a machine.
    [{ id: 2, conclusion: 'startup_failure', jobs: [] }, OLD],
    [{ id: 2, conclusion: 'failure', jobs: [{ ...FAILED, conclusion: 'cancelled' }] }, OLD],
    // Stopped by a person: what the live index says of it stands.
    [{ id: 2, conclusion: 'cancelled', jobs: [NOBODY] }, OLD],
  ];
  for (const runs of worlds) red(await look(github(runs).gh));
});

test('B-649: green again since the live index read it is green; a silent GitHub is not read; a green main asks nothing', async () => {
  assert.deepEqual(await look(github([{ id: 2, conclusion: 'success' }]).gh), { found: [] });
  const silent = async (args: string[]) => (args[0] === 'run' ? Promise.reject(new Error('silence')) : '[]');
  assert.match(why(await look(silent)), /silence/);
  assert.deepEqual(await look(silent, 'fine'), { found: [] });
});

test('B-649: a failure of an earlier attempt stays red when no machine took the next one', async () => {
  const run = { id: 2, conclusion: 'failure', jobs: [NOBODY], attempt: 3 };
  for (const before of [
    [[FAILED], [NOBODY]],
    [[NOBODY], [FAILED]],
  ]) {
    const { gh, sent } = github([{ ...run, before }, OLD]);
    red(await look(gh));
    assert.deepEqual(sent, []);
  }
  assert.match(why(await look(github([{ ...run, before: [[NOBODY], [PASSED]] }, OLD]).gh)), /did not run/);
});

test('B-649: main is green only when each workflow that failed has a newer good run; else it is not known', async () => {
  const unknown = async (runs: Run[], of: { failing?: string[]; evidence?: string } = {}) => {
    const said = await look(github(runs).gh, 'overdue', of);
    assert.match(why(said), /no newer good run/);
    assert.ok(!('over' in said), 'what was found before stays');
  };
  const good = { id: 5, conclusion: 'success' };
  await unknown([]);
  await unknown([{ ...good, name: 'Build' }]);
  await unknown([good], { failing: ['Mac', 'Build'] });
  await unknown([good], { failing: [] });
  await unknown([good], { evidence: 'https://github.com/voidbrain/alpha/actions/runs/6' });
  // One that did not run says nothing of another one that failed.
  await unknown([{ id: 5, conclusion: 'failure', jobs: [NOBODY] }], { failing: ['Mac', 'Build'] });
  const evidence = 'https://github.com/voidbrain/alpha/actions/runs/4';
  assert.deepEqual(await look(github([good]).gh, 'overdue', { evidence }), { found: [] });
});

test('B-649: a refused start is asked once for each commit, and its answer is still said', async () => {
  const db = new DatabaseSync(':memory:');
  const lost = (sha: string) => github([{ id: 2, sha, conclusion: 'failure', jobs: [NOBODY] }, OLD], true);
  const [first, again, other] = [lost('a'), lost('a'), lost('b')];
  for (const { gh } of [first, again, other])
    assert.match(why(await look(gh, 'overdue', { db })), /NERV could not start it again: HTTP 403\.$/);
  assert.deepEqual([first.sent.length, again.sent.length, other.sent.length], [1, 0, 1]);
});

test('B-649: a newer run that has ended does not wait', async () => {
  for (const conclusion of ['cancelled', 'skipped']) {
    const { gh, sent } = github([
      { id: 3, sha: 'b', conclusion },
      { id: 2, conclusion: 'failure', jobs: [NOBODY] },
      OLD,
    ]);
    assert.doesNotMatch(why(await look(gh)), /newer run waits/);
    assert.equal(sent.length, 1);
  }
});

test('B-649: no job is told of a run that did not run', async () => {
  const ask = { repo: 'alpha', kind: 'main-ci', subjects: ['ci'] } as const;
  const of = (runs: Run[]) => evidenceOf(new DatabaseSync(':memory:'), github(runs).gh, ask);
  const none = await of([{ id: 2, conclusion: 'failure', jobs: [NOBODY] }, OLD]);
  assert.match('unread' in none ? none.unread : JSON.stringify(none), /Mac did not run on main/);
  const both = await of([
    { id: 3, conclusion: 'failure', jobs: [NOBODY] },
    { id: 2, name: 'Build', conclusion: 'failure', jobs: [FAILED] },
  ]);
  const text = 'text' in both ? both.text : assert.fail(JSON.stringify(both));
  assert.match(text, /^Red on main at a{40}: Build\./);
  assert.doesNotMatch(text, /Mac/);
});

test('B-649: the join: a repair already open for it ends by itself, and main is neither red nor green', async () => {
  const s = keeperWorld();
  s.look('alpha', 'main-ci', [one('CI on main is red.', 'ci')]);
  await s.tick(NIGHT);
  assert.equal(s.offered().length, 1);
  s.queues.freeze(1, ['alpha:K-001-T01'], new Date(NIGHT));
  const { gh } = github([{ id: 2, conclusion: 'failure', jobs: [NOBODY] }, OLD]);
  s.look('alpha', 'main-ci', await look(gh), '2030-03-10T02:00:00Z');
  await s.tick('2030-03-10T02:05:00Z');
  assert.deepEqual([s.round.repairs.repairs()[0]!.state, s.outcome()[0]!.outcome], ['over', 'by-itself']);
  assert.deepEqual([s.offered(), s.told], [[], []]);
  const main = s.found.view(new Date('2030-03-10T02:10:00Z'))[0]!;
  assert.deepEqual([main.findings, main.state], [[], 'unread']);
  assert.match(main.unread.find((u) => u.kind === 'main-ci')!.why, /did not run/);
});
