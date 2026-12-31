// F-216-T06, F-216-T08: what NERV keeps of a coding job after it ended: its list entry, actions and output across a
// restart, and one row a run for the history. Across the runner, the store and the HTTP API; every secret is invented.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, it } from 'node:test';
import { createAgentRunner } from '../src/coding-agents.ts';
import { jobBranchWork, type CodingJobAgentOutput, type CodingJobAgentRunner } from '../src/coding-job.ts';
import { CodingJobHistory, type CodingRunsPage } from '../src/coding-job-history.ts';
import { readOutputEvents, type CodingJobSummary } from '../src/coding-job-output.ts';
import { CodingJobs, type CodingJobStart } from '../src/coding-job-runner.ts';
import { JobEvents, type JobAction, type JobActionsRead } from '../src/job-events.ts';
import { jobFacts } from '../src/job-page.ts';
import { jobLines } from '../src/job-panel.ts';
import { jobCells } from '../src/jobs-list.ts';
import { methodSchemas } from '../src/rpc-schemas.ts';
import { MAX_FRAME_BYTES } from '../src/rpc.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { LONG_LIMIT_MS, limitWhenSeen } from './fixtures/limit-when-seen.ts';

const SECRET = 'ghp_inventedINVENTED0123456789ABCD';
const root = mkdtempSync(join(tmpdir(), 'nerv-job-history-'));
after(() => rmSync(root, { recursive: true, force: true }));
const token = 'h'.repeat(32);
const headers = { authorization: 'Bearer ' + token };

const repo = join(root, 'sample');
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...args], {
    encoding: 'utf8',
  });
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
writeFileSync(join(repo, 'a.txt'), '1\n');
git(repo, 'add', '.');
git(repo, 'commit', '-qm', 'a');

const use = (id: string, name: string, input: unknown) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
});
const res = (id: string, content: string) => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
});

type Agent = (
  worktree: string,
  say: { out: (text: string) => void; message: (m: unknown) => void },
  signal: AbortSignal,
) => Promise<Partial<CodingJobAgentOutput>>;
const agentOf =
  (agent: Agent): CodingJobAgentRunner =>
  async (worktree, _prompt, signal, out, message) => ({
    testPassed: true,
    testSummary: 'Done',
    tokens: 125,
    costUsd: 0,
    ...(await agent(worktree, { out: (t) => out?.(t), message: (m) => message?.(m) }, signal)),
  });
const commit = (worktree: string, files: string[]) => {
  for (const f of files) writeFileSync(join(worktree, f), 'x\n');
  git(worktree, 'add', '.');
  git(worktree, 'commit', '-qm', 'work');
};

let n = 0;
const newDb = () => join(mkdtempSync(join(root, `db-${n++}-`)), 'nerv.db');
function open(path: string, agent: Agent = async () => ({}), localPath = repo) {
  const store = new Store(path);
  store.codingJobs = new CodingJobs({
    db: store.db,
    allowlist: () => [{ id: 'sample', localPath, defaultBranch: 'main' }],
    runnerFor: () => agentOf(agent),
    notify: () => {},
  });
  const start = (input: Partial<CodingJobStart> = {}) =>
    store.codingJobs!.start(
      { repoId: 'sample', agent: 'claude', prompt: 'p', ...input },
      store.ledger.openSortie('owner', 'x', 'trusted'),
    ).jobId;
  const ran = async (input: Partial<CodingJobStart> = {}) => {
    const id = start(input);
    await store.codingJobs!.settled(id);
    return id;
  };
  return { store, start, ran };
}
async function served<T>(store: Store, read: (base: string) => Promise<T>): Promise<T> {
  const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  try {
    return await read(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/coding`);
  } finally {
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  }
}
const jobsOf = (store: Store) =>
  served(
    store,
    async (base) => ((await (await fetch(`${base}/jobs`, { headers })).json()) as { jobs: CodingJobSummary[] }).jobs,
  );
const runsOf = (store: Store, query = '') =>
  served(store, async (base) => {
    const r = await fetch(`${base}/runs${query}`, { headers });
    assert.equal(r.status, 200, await r.clone().text());
    return (await r.json()) as CodingRunsPage;
  });
/** The whole stream of an ended job, as the page reads it. */
const streamOf = (store: Store, jobId: string) =>
  served(store, async (base) => {
    const r = await fetch(`${base}/jobs/${jobId}/output`, { headers });
    assert.equal(r.status, 200);
    const { events } = readOutputEvents('', await r.text());
    const actions = new Map<number, JobAction>();
    let earlier = 0;
    for (const e of events)
      if (e.event === 'actions') {
        earlier = (e.data as JobActionsRead).earlier;
        for (const a of (e.data as JobActionsRead).actions) actions.set(a.seq, a);
      }
    const words = events.filter((e) => e.event === 'output').map((e) => (e.data as { text: string }).text);
    return { actions: [...actions.values()], earlier, words: words.join(''), ended: events.at(-1)?.event === 'end' };
  });
const holds = (path: string, needle: string) =>
  ['', '-wal'].some((s) => {
    try {
      return readFileSync(path + s).includes(needle);
    } catch {
      return false;
    }
  });
/** What a service that died leaves: its receipt names a process that is gone. */
const runnerGone = (store: Store) => store.db.exec("UPDATE eva_jobs SET runner=999999, runner_started='gone'");

describe('F-216-T06: a finished job keeps its actions after a restart', () => {
  it('its list entry, actions and output are the same once the Store is opened again; no secret reaches the file', async () => {
    const path = newDb();
    const first = open(path, async (_w, say) => {
      say.message(use('r', 'Read', { file_path: 'a.txt' }));
      say.message(res('r', '1'));
      say.message(use('t', 'Bash', { command: `API_KEY=${SECRET} npm test` }));
      say.out(`running with ${SECRET}\nperché\n`);
      say.message(res('t', `not ok 1 - one\n  error: ${SECRET}\n# pass 3\n# fail 1`));
      return {};
    });
    const jobId = await first.ran({ stepId: 'F-216-T06' });
    const [entry] = await jobsOf(first.store);
    const seen = await streamOf(first.store, jobId);
    first.store.close();
    assert.equal(entry!.jobId, jobId);
    assert.equal(seen.actions.length, 2);

    const again = open(path);
    try {
      assert.deepEqual(await jobsOf(again.store), [entry]);
      assert.deepEqual(await streamOf(again.store, jobId), seen);
      assert.match(seen.words, /running with \[redacted\]\nperché/);
      assert.ok(seen.ended);
    } finally {
      again.store.close();
    }
    assert.equal(holds(path, 'INVENTED'), false, 'the invented secret is in the database file');
    assert.ok(holds(path, 'npm test'), 'the search above would find a kept text');
  });

  it('a job cut off by a stop keeps what it had, marked interrupted', async () => {
    const path = newDb();
    const first = open(path, async (_w, say, signal) => {
      say.message(use('t', 'Bash', { command: 'npm test' }));
      say.out('half way\n');
      await new Promise((r) => signal.addEventListener('abort', r));
      return {};
    });
    const jobId = first.start();
    for (const end = Date.now() + 20_000; !holds(path, 'half way') && Date.now() < end;)
      await new Promise((r) => setTimeout(r, 50));
    // The file as the stopped service leaves it: this process still holds the job, so another copy is opened.
    const copy = newDb();
    first.store.db.exec(`VACUUM INTO '${copy}'`);
    first.store.codingJobs!.stop(jobId);
    await first.store.codingJobs!.settled(jobId);
    first.store.close();

    const again = open(copy);
    try {
      runnerGone(again.store);
      again.store.recoverQueues();
      const [entry] = await jobsOf(again.store);
      assert.equal(entry!.jobId, jobId);
      assert.equal(entry!.state, 'cancelled');
      assert.equal((entry as { interrupted?: boolean }).interrupted, true);
      const seen = await streamOf(again.store, jobId);
      assert.deepEqual(
        seen.actions.map((a) => [a.kind, a.details?.command]),
        [['test', 'npm test']],
      );
      assert.equal(seen.words, 'half way\n');
      assert.ok(seen.ended);
    } finally {
      again.store.close();
    }
  });

  it('a long job: the dropped actions stay dropped, and a part fits between the processes', async () => {
    const path = newDb();
    const first = open(path, async (_w, say) => {
      for (let i = 0; i < 520; i++) {
        say.message(use(`c${i}`, 'Bash', { command: `echo ${i} ${'界'.repeat(200)}` }));
        say.message(res(`c${i}`, String(i)));
      }
      return {};
    });
    const jobId = await first.ran();
    const seen = await streamOf(first.store, jobId);
    first.store.close();
    assert.ok(seen.earlier >= 20);
    const again = open(path);
    try {
      assert.deepEqual(await streamOf(again.store, jobId), seen);
      for (let cursor = 0, more = true; more;) {
        const part = again.store.codingJobActions(jobId, cursor)!;
        assert.ok(Buffer.byteLength(JSON.stringify(part)) < 60_000);
        ({ cursor, more } = part);
      }
    } finally {
      again.store.close();
    }
  });
});

describe('F-216-T06: the limits on what is kept', () => {
  const row = (id: string, started: string) => ({
    jobId: id,
    worktreeJob: id,
    repoId: 'sample',
    agent: 'claude',
    model: null,
    stepId: null,
    started,
    state: 'running' as const,
  });
  const write = (history: CodingJobHistory, id: string, started: string, chars = 100) => {
    history.begin(row(id, started));
    const events = new JobEvents();
    events.add({ kind: 'message', title: 'x', start: started, foldKey: 'message' });
    history.log(id, events, () => ({ text: 'y'.repeat(chars), offset: chars })).flush();
    history.end(id, { state: 'completed', result: 'finished' }, new Date(started));
  };
  const kept = (history: CodingJobHistory, ids: string[]) => ids.filter((id) => history.output(id, 0)?.text);

  it('keeps the actions and output of the newest jobs, by number, by size and by age; the rows stay', () => {
    const db = new DatabaseSync(':memory:');
    const at = (day: number) => new Date(Date.UTC(2026, 0, day)).toISOString();
    const history = new CodingJobHistory(db, { logs: 3, logDays: 10, logBytes: 5000, runs: 6, runDays: 100 });
    for (let i = 1; i <= 5; i++) write(history, `n${i}`, at(i));
    const ids = ['n1', 'n2', 'n3', 'n4', 'n5'];
    assert.deepEqual(kept(history, ids), ['n3', 'n4', 'n5'], 'by number');
    write(history, 'big', at(6), 4800);
    assert.deepEqual(kept(history, [...ids, 'big']), ['big'], 'by size');
    write(history, 'late', at(20));
    assert.deepEqual(kept(history, ['big', 'late']), ['late'], 'by age');
    assert.equal(history.page({}).runs.length, 6, 'the rows have their own limit');
    write(history, 'last', at(125));
    assert.deepEqual(
      history.page({}).runs.map((r) => r.jobId),
      ['last'],
      'a row goes with its age',
    );
    db.close();
  });

  it('a job whose actions are gone says so', () => {
    const db = new DatabaseSync(':memory:');
    const history = new CodingJobHistory(db, { logs: 1, logDays: 10, logBytes: 5000, runs: 6, runDays: 100 });
    write(history, 'n1', '2026-01-01T00:00:00.000Z');
    write(history, 'n2', '2026-01-02T00:00:00.000Z');
    assert.deepEqual(history.actions('n1', 0), {
      actions: [],
      cursor: 0,
      earlier: 0,
      more: false,
      reason: 'the actions of this job are no longer kept',
    });
    assert.equal(history.actions('n2', 0)?.actions.length, 1);
    assert.equal(history.actions('unknown', 0), undefined);
    db.close();
  });
});

describe('F-216-T08: one row a run, with what it came to', () => {
  it('keeps step, result, tests, files, tokens and cost of each run, also after a restart', async () => {
    const path = newDb();
    const outcomes: Agent[] = [
      async (w, say) => {
        say.message(use('t', 'Bash', { command: 'npm test' }));
        say.message(res('t', '# pass 12\n# fail 0'));
        commit(w, ['b.txt', 'c.txt']);
        return { testSummary: `All done ${SECRET}`, costUsd: 0.42 };
      },
      async () => ({ testSummary: 'Nothing to change' }),
      async () => ({ testPassed: false, testSummary: 'Two tests fail' }),
      async () => {
        throw new Error('claude exit 1: broken');
      },
    ];
    const first = open(path, (...a) => outcomes.shift()!(...a));
    const done = await first.ran({ stepId: 'F-216-T08', onBehalfOf: 'queue 2' });
    const idle = await first.ran();
    const bad = await first.ran();
    const broken = await first.ran();
    const before = await runsOf(first.store);
    first.store.close();
    // The real agents' last words come hidden already (B-550-T03); this one's do not, and the row hides them itself.

    const again = open(path);
    try {
      const { runs } = await runsOf(again.store);
      assert.deepEqual(runs, before.runs);
      assert.deepEqual(
        runs.map((r) => [r.jobId, r.result]),
        [
          [broken, 'failed'],
          [bad, 'failed'],
          [idle, 'no-changes'],
          [done, 'finished'],
        ],
      );
      const run = runs[3]!;
      assert.equal(run.stepId, 'F-216-T08');
      assert.equal(run.queue, 2);
      assert.deepEqual(run.tests, { passed: 12, failed: 0 });
      assert.equal(run.filesChanged, 2);
      assert.deepEqual(run.lines, { added: 2, removed: 0 });
      assert.deepEqual(run.spend, { tokens: 125, costUsd: 0.42 });
      assert.equal(run.detail, 'All done [redacted]');
      assert.ok(run.ended);
      // A subscription job has its tokens too; what is not known is absent, never a zero.
      assert.deepEqual(runs[2]!.spend, { tokens: 125, costUsd: 0 });
      assert.equal(runs[2]!.tests, undefined);
      assert.equal(runs[0]!.spend, undefined);
      // Why it failed stands apart from what NERV did with the work it left.
      assert.equal(runs[0]!.detail, 'claude exit 1: broken.');
      assert.match(runs[0]!.leftover!, /^No uncommitted work was left \(branch coding\/.*, worktree .*\)\.$/);
      assert.equal(runs[0]!.pushed, false);
      assert.equal(run.leftover, undefined);
    } finally {
      again.store.close();
    }
  });

  it("a failed run's result and what NERV did with its work are two texts, whatever its folder is called", async () => {
    const odd = join(root, 'odd (a). b; nothing was pushed. c');
    git(root, 'clone', '-q', repo, odd);
    const s = open(
      newDb(),
      async (w) => {
        writeFileSync(join(w, 'left.txt'), 'x\n');
        throw new Error('It broke');
      },
      odd,
    );
    try {
      const jobId = await s.ran();
      const [run] = (await runsOf(s.store)).runs;
      assert.equal(run!.detail, 'It broke.');
      const where = `(branch coding/${jobId}, worktree ${join(`${odd}.worktrees`, 'job-')}`;
      assert.ok(run!.leftover!.startsWith(`The work in progress is committed as "WIP: job failed" ${where}`));
      assert.ok(run!.leftover!.endsWith('); nothing was pushed.'), run!.leftover);
    } finally {
      s.store.close();
    }
  });

  it('a job stopped by its own use limit has failed, and what NERV did with its work is a text of its own', async () => {
    const said = 'Stopped: it reached its limit of $3.00 (used $3.01).';
    const s = open(newDb(), async (w) => {
      writeFileSync(join(w, 'half.txt'), 'x\n');
      return { testPassed: false, testSummary: said, tokens: 20_429, costUsd: 3.01, reachedLimit: true };
    });
    try {
      const jobId = await s.ran();
      const [run] = (await runsOf(s.store)).runs;
      assert.deepEqual([run!.result, run!.detail, run!.filesChanged], ['failed', said, 1]);
      assert.ok(
        run!.leftover!.startsWith(
          `The work in progress is committed as "WIP: job reached its limit" (branch coding/${jobId}`,
        ),
      );
    } finally {
      s.store.close();
    }
  });

  it('a job that used more than 3 dollars goes on to its end, and its notice says what it used', async () => {
    for (const [costUsd, told] of [
      [4.2, 4.2],
      [2.9, undefined],
    ] as const) {
      const s = open(newDb(), async () => ({ testPassed: true, testSummary: 'Done.', tokens: 9, costUsd }));
      try {
        await s.ran();
        const kept = s.store.db.prepare('SELECT notice FROM delivery_coding_jobs').all() as { notice: string }[];
        assert.equal((JSON.parse(kept.at(-1)!.notice) as { usedUsd?: number }).usedUsd, told);
      } finally {
        s.store.close();
      }
    }
  });

  it('the leftover work in an older receipt is only what NERV says of a failed run, and nothing around it', () => {
    const store = new Store(newDb());
    const history = new CodingJobHistory(store.db);
    const where = '(branch coding/job-0000000a, worktree /w/sample.worktrees/job-0000000a)';
    const cost =
      'API credit: $1.20 counted by the proxy; the $3.00 reservation stays unsettled for the day cap (no result).';
    const lefts = [
      `No uncommitted work was left ${where}.`,
      `The work in progress is committed as "WIP: job timed out" ${where}; nothing was pushed.`,
      `The work in progress could not be committed (index.lock exists): it stays uncommitted in ${where.slice(1, -1)}.`,
    ];
    const came = (detail: string, state: 'failed' | 'completed') => {
      const row = { jobId: 'a', worktreeJob: 'a', repoId: 's', agent: 'claude', model: null, stepId: null };
      history.begin({ ...row, started: '2026-12-20T10:00:00.000Z', state: 'running' });
      store.db
        .prepare(
          "INSERT OR REPLACE INTO eva_jobs(id, sortie_id, lock_key, hash, state, started, ended, detail) VALUES('coding-a', 's', 'coding:s', 'claude:', ?, 't', 't', ?)",
        )
        .run(state, detail);
      history.settle();
      const [run] = history.page({ run: 'a' }).runs;
      return [run!.detail, run!.leftover];
    };
    try {
      for (const left of lefts) {
        assert.deepEqual(came(`It broke. ${left}`, 'failed'), ['It broke.', left]);
        assert.deepEqual(came(`It broke. ${left} ${cost}`, 'failed'), [`It broke. ${cost}`, left]);
        assert.deepEqual(came(left, 'completed'), [left, undefined], "an agent's own words stay");
      }
      came(`It broke. ${lefts[0]}`, 'failed');
      assert.equal(history.page({ q: 'coding/job-0000000a' }).runs.length, 1, 'found by its branch');
    } finally {
      store.close();
    }
  });

  it('the files of a failed run count what NERV committed for it; work nobody committed is not counted as none', async () => {
    let stop = () => {};
    const s = open(newDb(), async (w) => {
      writeFileSync(join(w, 'left1.txt'), 'x\n'.repeat(4));
      writeFileSync(join(w, 'left2.txt'), 'x\n');
      stop();
      throw new Error('broke');
    });
    try {
      await s.ran();
      const [failed] = (await runsOf(s.store)).runs;
      assert.match(failed!.leftover!, /is committed as "WIP: job failed"/);
      assert.deepEqual([failed!.filesChanged, failed!.lines], [2, { added: 5, removed: 0 }]);
      const jobs = s.store.codingJobs!;
      stop = () => void jobs.stop(jobs.list()[0]!.jobId);
      await s.ran();
      const [stopped] = (await runsOf(s.store)).runs;
      assert.equal(stopped!.result, 'stopped');
      assert.deepEqual([stopped!.filesChanged, stopped!.lines], [undefined, undefined]);
    } finally {
      s.store.close();
    }
  });

  it('F-216-T11: a failed or stopped job can be tried again: what it was started with, on its own page only', async () => {
    const path = newDb();
    let stop = () => {};
    const s = open(path, async (_w, _say, signal) => {
      stop();
      if (signal.aborted) return {};
      throw new Error('broke');
    });
    const one = async (store: Store, id: string) => (await runsOf(store, `?run=${id}`)).runs[0]!;
    const failed = await s.ran({ model: 'opus', stepId: 'F-001-T01', prompt: 'Sort the list.' });
    const again = { repoId: 'sample', agent: 'claude', model: 'opus', stepId: 'F-001-T01', prompt: 'Sort the list.' };
    assert.deepEqual((await one(s.store, failed)).retry, again);
    assert.ok(!(await runsOf(s.store)).runs.some((r) => r.retry), 'not in the list');
    // The page shows the whole text a press sends: with the note the step has now.
    s.store.stepNotes().save({ ref: 'sample:F-001-T01', text: 'By name first.' });
    const noted = (await one(s.store, failed)).retry!;
    assert.match(noted.prompt, /^Sort the list\.\n\nThe owner's note on this step \(.*\): By name first\.$/);
    const sent = await s.store.pressJob({ press: randomUUID(), from: 'dashboard', again: failed });
    const { args } = s.store.db.prepare('SELECT args FROM actions WHERE sortie_id=?').get(sent.sortieId) as {
      args: string;
    };
    assert.deepEqual(JSON.parse(args), noted);
    await s.store.codingJobs!.settled(sent.started!);
    s.store.stepNotes().drop('sample:F-001-T01');
    // A run that was asked for changes tries the whole job again, not the change alone.
    const sortie = s.store.ledger.openSortie('owner', 'x', 'trusted');
    const { runId } = s.store.codingJobs!.followUp({ jobId: failed, prompt: 'Only the names.' }, sortie);
    await s.store.codingJobs!.settled(runId);
    assert.deepEqual((await one(s.store, runId)).retry, again);
    const steps = await s.ran({ prompt: 'Two parts.', steps: ['First.', 'Then.'] });
    assert.deepEqual((await one(s.store, steps)).retry?.steps, ['First.', 'Then.']);
    // Never a secret, nor more than one request holds: then the job cannot be tried again.
    for (const prompt of ['Use ghp_inventedINVENTED0123456789ABCD.', 'x'.repeat(8000)])
      assert.equal((await one(s.store, await s.ran({ prompt }))).retry, undefined);
    assert.ok(!holds(path, 'ghp_invented'));
    stop = () => void s.store.codingJobs!.stop(s.store.codingJobs!.list()[0]!.jobId);
    assert.equal((await one(s.store, await s.ran())).retry?.prompt, 'p');
    s.store.close();
    // Also after a restart; a finished job has nothing to try again.
    const later = open(path);
    try {
      assert.deepEqual((await one(later.store, failed)).retry, again);
      assert.equal((await one(later.store, await later.ran())).retry, undefined);
    } finally {
      later.store.close();
    }
  });

  it('Stop names its run: the page of an ended run never stops the follow-up that runs now', async () => {
    let waiting = false;
    const s = open(newDb(), async (_w, _say, signal) => {
      if (waiting) await new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('stopped'))));
      return {};
    });
    try {
      const jobId = await s.ran();
      waiting = true;
      const sortie = s.store.ledger.openSortie('owner', 'x', 'trusted');
      const { runId } = s.store.codingJobs!.followUp({ jobId, prompt: 'again' }, sortie);
      assert.throws(() => s.store.codingJobs!.stop(jobId, jobId), /not running/);
      assert.deepEqual(s.store.codingJobs!.stop(jobId, runId).stopping, [runId]);
      await s.store.codingJobs!.settled(runId);
    } finally {
      s.store.close();
    }
  });

  it('a stopped job is stopped; one that runs is running', async () => {
    const s = open(newDb(), async (_w, _say, signal) => {
      await new Promise((r) => signal.addEventListener('abort', r));
      return {};
    });
    try {
      const jobId = s.start();
      assert.deepEqual(
        (await runsOf(s.store)).runs.map((r) => [r.result, r.ended]),
        [['running', undefined]],
      );
      s.store.codingJobs!.stop(jobId);
      await s.store.codingJobs!.settled(jobId);
      assert.deepEqual(
        (await runsOf(s.store)).runs.map((r) => [r.result, r.interrupted]),
        [['stopped', undefined]],
      );
    } finally {
      s.store.close();
    }
  });

  it('the PR NERV opened for the job, and how it ended, are on its run', async () => {
    const s = open(newDb(), async (w) => (commit(w, ['pr.txt']), {}));
    try {
      const jobId = await s.ran();
      const url = 'https://github.com/example/sample/pull/7';
      s.store.watchPr(url);
      s.store.jobPrOpened(`coding/${jobId}`, url);
      const pr = async () => {
        const [run] = (await runsOf(s.store)).runs;
        return [run!.pr, run!.prUrl, run!.prState];
      };
      assert.deepEqual(await pr(), [7, url, 'open']);
      assert.equal((await runsOf(s.store)).runs[0]!.pushed, true, 'a branch with a PR was pushed');
      s.store.prThreads.record('example/sample#7', {
        state: 'MERGED',
        mergeable: '',
        reviewDecision: '',
        statusCheckRollup: [],
      });
      assert.deepEqual(await pr(), [7, url, 'merged']);
      const [run] = (await runsOf(s.store)).runs;
      assert.ok(run!.prEnded && Math.abs(Date.now() - Date.parse(run!.prEnded)) < 60_000);
    } finally {
      s.store.close();
    }
  });

  it('a Git that hangs does not keep a job from ending', { skip: process.platform === 'win32' }, async () => {
    const bin = mkdtempSync(join(root, 'bin-'));
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nexec sleep 60\n', { mode: 0o755 });
    const path = process.env.PATH;
    const start = Date.now();
    try {
      process.env.PATH = `${bin}:${path}`;
      const work = jobBranchWork(
        { id: 'sample', localPath: repo, defaultBranch: 'main' },
        'coding/x',
        AbortSignal.timeout(300),
      );
      await assert.rejects(work, { name: 'AbortError' });
    } finally {
      process.env.PATH = path;
    }
    assert.ok(Date.now() - start < 30_000);
  });

  it('a second PR of a job is on the runs from then on; the runs before keep theirs', async () => {
    const s = open(newDb());
    const again = async (jobId: string) => {
      const sortie = s.store.ledger.openSortie('owner', 'x', 'trusted');
      const { runId } = s.store.codingJobs!.followUp({ jobId, prompt: 'again' }, sortie);
      await s.store.codingJobs!.settled(runId);
    };
    try {
      const jobId = await s.ran();
      s.store.jobPrOpened(`coding/${jobId}`, 'https://github.com/example/sample/pull/9');
      await again(jobId);
      s.store.jobPrOpened(`coding/${jobId}`, 'https://github.com/example/sample/pull/10');
      await again(jobId);
      assert.deepEqual(
        (await runsOf(s.store)).runs.map((r) => [r.pr, r.prUrl?.split('/').at(-1)]),
        [
          [10, '10'],
          [10, '10'],
          [9, '9'],
        ],
      );
    } finally {
      s.store.close();
    }
  });

  it('a follow-up is a run of the first job, with its PR; one that adds nothing has no changes', async () => {
    const work: string[][] = [['f1.txt'], []];
    const s = open(newDb(), async (w) => {
      const files = work.shift()!;
      if (files.length) commit(w, files);
      return {};
    });
    try {
      const jobId = await s.ran({ stepId: 'F-216-T08' });
      s.store.jobPrOpened(`coding/${jobId}`, 'https://github.com/example/sample/pull/8');
      const { runId } = s.store.codingJobs!.followUp(
        { jobId, prompt: 'again' },
        s.store.ledger.openSortie('owner', 'x', 'trusted'),
      );
      await s.store.codingJobs!.settled(runId);
      const { runs } = await runsOf(s.store);
      assert.deepEqual(
        runs.map((r) => [r.jobId, r.worktreeJob, r.stepId, r.result, r.pr]),
        [
          [runId, jobId, 'F-216-T08', 'no-changes', 8],
          [jobId, jobId, 'F-216-T08', 'finished', 8],
        ],
      );
      // A page of one job reads that run alone; one NERV does not know gives none.
      assert.deepEqual((await runsOf(s.store, `?run=${jobId}`)).runs, [runs[1]]);
      assert.deepEqual((await runsOf(s.store, '?run=job-ffffffff')).runs, []);
    } finally {
      s.store.close();
    }
  });
});

describe('F-216-T08: jobs from before the history', () => {
  it('B-623: a history made before the prompt was kept takes new runs, and keeps its rows', () => {
    const db = new DatabaseSync(':memory:');
    const run = (jobId: string): CodingJobSummary => ({
      jobId,
      worktreeJob: jobId,
      repoId: 'sample',
      agent: 'claude',
      model: null,
      stepId: null,
      started: new Date().toISOString(),
      state: 'running',
    });
    new CodingJobHistory(db).begin(run('job-00000001'));
    db.exec('ALTER TABLE coding_runs DROP COLUMN prompt');
    const history = new CodingJobHistory(db);
    history.begin(run('job-00000002'), { prompt: 'Fix the gate.' });
    assert.equal(history.promptOf('job-00000002'), 'Fix the gate.');
    assert.equal(history.promptOf('job-00000001'), undefined);
    assert.equal(history.firstOf('job-00000001')?.jobId, 'job-00000001');
    assert.equal(history.firstOf('job-00000002')?.older, undefined, 'a new run is no older one');
    new CodingJobHistory(db);
    db.close();
  });

  it('an older database keeps its rows and gains its runs, with what it had and no zero for the rest', async () => {
    const path = newDb();
    const old = new Store(path);
    old.db.exec('DROP TABLE coding_runs; DROP TABLE coding_run_logs; DROP TABLE coding_run_actions');
    const eva = (id: string, state: string, started: string, detail: string, hash = 'claude:sonnet') =>
      old.db
        .prepare("INSERT INTO eva_jobs VALUES(?, 's', 'coding:sample', ?, ?, ?, ?, ?, 999999, 'gone')")
        .run(id, hash, state, started, state === 'running' ? null : started, detail);
    eva('coding-f-100-t02-0123abcd', 'completed', '2026-12-01T10:00:00.000Z', `Good ${SECRET}`);
    eva('coding-f-100-t02-0123abcd-c1a2b', 'failed', '2026-12-01T11:00:00.000Z', 'Bad');
    eva('coding-job-89abcdef', 'cancelled', '2026-12-01T12:00:00.000Z', 'Stopped', 'codex:');
    eva('coding-job-00000001', 'uncertain', '2026-12-01T13:00:00.000Z', 'Interrupted');
    eva('coding-job-00000002', 'running', '2026-12-01T14:00:00.000Z', '');
    // The end of a long one was cut before anything was hidden: a token cut there does not look like one.
    eva(
      'coding-job-00000004',
      'failed',
      '2026-12-01T08:00:00.000Z',
      'It broke. The work in progress is committed as "WIP: job failed" (branch coding/x, worktree /x); nothing was pushed.',
    );
    const cut = ' ghp_INVENTEDinvent';
    eva(
      'coding-job-00000003',
      'failed',
      '2026-12-01T09:00:00.000Z',
      'word '.repeat(200).slice(0, 600 - cut.length) + cut,
    );
    eva('other-1', 'completed', '2026-12-01T15:00:00.000Z', 'not a coding job');
    old.db.exec(
      "INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, started) VALUES(3, 1, 'sample:F-100-T02', 'f-100-t02-0123abcd', 'claude', 'sonnet', 'ended', 0, 't')",
    );
    const evaRows = old.db.prepare('SELECT * FROM eva_jobs').all();
    old.close();

    for (let time = 0; time < 2; time++) {
      const s = open(path);
      try {
        s.store.recoverQueues();
        const { runs } = await runsOf(s.store);
        assert.deepEqual(
          runs.map((r) => [r.jobId, r.worktreeJob, r.stepId, r.agent, r.model, r.result, r.queue, r.interrupted]),
          [
            ['job-00000002', 'job-00000002', null, 'claude', 'sonnet', 'stopped', undefined, true],
            ['job-00000001', 'job-00000001', null, 'claude', 'sonnet', 'stopped', undefined, true],
            ['job-89abcdef', 'job-89abcdef', null, 'codex', null, 'stopped', undefined, undefined],
            [
              'f-100-t02-0123abcd-c1a2b',
              'f-100-t02-0123abcd',
              'F-100-T02',
              'claude',
              'sonnet',
              'failed',
              undefined,
              undefined,
            ],
            ['f-100-t02-0123abcd', 'f-100-t02-0123abcd', 'F-100-T02', 'claude', 'sonnet', 'finished', 3, undefined],
            ['job-00000003', 'job-00000003', null, 'claude', 'sonnet', 'failed', undefined, undefined],
            ['job-00000004', 'job-00000004', null, 'claude', 'sonnet', 'failed', undefined, undefined],
          ],
        );
        for (const r of runs) {
          assert.equal(r.older, true);
          assert.equal('tests' in r || 'filesChanged' in r || 'spend' in r, false);
        }
        assert.equal(runs[4]!.batch, 1);
        assert.equal(runs[4]!.detail, 'Good [redacted]');
        assert.match(runs[5]!.detail!, /^word word .*wo/);
        assert.doesNotMatch(runs[5]!.detail!, /ghp_/);
        assert.equal(runs[6]!.detail, 'It broke.');
        assert.match(runs[6]!.leftover!, /^The work in progress is committed .* nothing was pushed\.$/);
        assert.deepEqual((await runsOf(s.store, '?q=INVENTEDinv')).runs, []);
        assert.equal(s.store.db.prepare('SELECT count(*) AS n FROM eva_jobs').get()!.n, evaRows.length);
        // A new job on the upgraded database is a full row above them.
        if (time) {
          s.store.db.exec("UPDATE eva_jobs SET state='reconciled' WHERE state='uncertain'");
          const id = await s.ran();
          const [run] = (await runsOf(s.store)).runs;
          assert.deepEqual([run!.jobId, run!.older, run!.result], [id, undefined, 'no-changes']);
        }
      } finally {
        s.store.close();
      }
    }
  });
});

describe('F-216-T09: the titles of the jobs from before the history', () => {
  it("an older job has its step's title when the repository still holds the step, and is found by it", async () => {
    const steps = join(root, 'steps');
    mkdirSync(join(steps, 'docs/work/tasks'), { recursive: true });
    writeFileSync(join(steps, 'docs/work/tasks/F-100-T02.json'), JSON.stringify({ title: `Sort by day ${SECRET}` }));
    const path = newDb();
    const old = new Store(path);
    old.db.exec('DROP TABLE coding_runs; DROP TABLE coding_run_logs; DROP TABLE coding_run_actions');
    const at = '2026-12-01T10:00:00.000Z';
    const eva = old.db.prepare(
      "INSERT INTO eva_jobs VALUES(?, 's', ?, 'claude:sonnet', 'completed', ?, ?, 'Good', 999999, 'gone')",
    );
    eva.run('coding-f-100-t02-0123abcd', 'coding:sample', at, at);
    eva.run('coding-f-100-t03-0123abcd', 'coding:sample', at, at);
    eva.run('coding-f-100-t02-89abcdef', 'coding:elsewhere', at, at);
    old.close();
    const { store } = open(path, undefined, steps);
    try {
      store.recoverQueues();
      const { runs } = await runsOf(store);
      assert.deepEqual(Object.fromEntries(runs.map((r) => [r.jobId, r.title])), {
        'f-100-t02-0123abcd': 'Sort by day [redacted]',
        'f-100-t03-0123abcd': undefined,
        'f-100-t02-89abcdef': undefined,
      });
      assert.deepEqual(
        (await runsOf(store, '?q=sort')).runs.map((r) => r.jobId),
        ['f-100-t02-0123abcd'],
      );
    } finally {
      store.close();
    }
  });
});

describe('F-216-T08: one read gives a page of runs', () => {
  const filled = () => {
    const store = new Store(newDb());
    const history = new CodingJobHistory(store.db);
    const add = (id: string, over: object, end: object, hour: number, extra: object = {}) => {
      const started = new Date(Date.UTC(2026, 11, 20, hour)).toISOString();
      history.begin(
        {
          jobId: id,
          worktreeJob: id,
          repoId: 'sample',
          agent: 'claude',
          model: null,
          stepId: null,
          started,
          state: 'running',
          ...over,
        },
        extra,
      );
      history.end(id, { state: 'completed', result: 'finished', ...end });
    };
    add('a-1', { stepId: 'F-001-T01' }, { detail: 'Added 100% of it' }, 1, { queue: 2, title: 'A first step' });
    add('b-1', { repoId: 'other', agent: 'codex' }, { state: 'failed', result: 'failed', detail: 'broke a_b' }, 2);
    add('c-1', {}, { result: 'no-changes' }, 3);
    add('d-1', { agent: 'claude-sdk' }, {}, 4, { lane: 'lane-1' });
    return { store, history };
  };

  it('newest first, a page at a time, also when runs started at the same moment', async () => {
    const { store, history } = filled();
    try {
      const started = '2026-12-21T00:00:00.000Z';
      for (const id of ['e-1', 'e-2', 'e-3'])
        history.begin({
          jobId: id,
          worktreeJob: id,
          repoId: 'sample',
          agent: 'claude',
          model: null,
          stepId: null,
          started,
          state: 'running',
        });
      const seen: string[] = [];
      let before: string | undefined;
      do {
        const page = await runsOf(store, `?limit=2${before ? `&before=${encodeURIComponent(before)}` : ''}`);
        assert.ok(page.runs.length <= 2);
        seen.push(...page.runs.map((r) => r.jobId));
        before = page.next;
      } while (before);
      assert.deepEqual(seen, ['e-3', 'e-2', 'e-1', 'd-1', 'c-1', 'b-1', 'a-1']);
    } finally {
      store.close();
    }
  });

  it('the first page says how many runs its questions find, how many of them run, and what there is to choose', async () => {
    const { store, history } = filled();
    try {
      const all = (await runsOf(store)).of!;
      assert.equal(all.total, 4);
      const one = history.page({ q: 'a-1' });
      assert.deepEqual([one.runs.length, one.of!.total, one.of!.running], [1, 1, 0]);
      // The choices are those of every run, whatever is chosen now.
      assert.deepEqual([one.of!.projects, one.of!.agents], [all.projects, all.agents]);
      assert.ok(all.projects.length > 1 && all.agents.length > 1);
      history.begin({
        jobId: 'e-1',
        worktreeJob: 'e-1',
        repoId: 'sample',
        agent: 'claude',
        model: null,
        stepId: null,
        started: '2026-12-22T10:00:00.000Z',
        state: 'running',
      });
      const page = await runsOf(store, '?limit=2');
      assert.deepEqual([page.runs.length, page.of!.total, page.of!.running], [2, 5, 1]);
      assert.equal((await runsOf(store, `?before=${encodeURIComponent(page.next!)}`)).of, undefined);
    } finally {
      store.close();
    }
  });

  it('searches and filters by project, agent, result, queue or by hand, and period', async () => {
    const { store } = filled();
    try {
      const ids = async (q: string) => (await runsOf(store, `?${q}`)).runs.map((r) => r.jobId);
      assert.deepEqual(await ids('q=first'), ['a-1']);
      assert.deepEqual(await ids('q=f-001'), ['a-1']);
      assert.deepEqual(await ids('q=100%25'), ['a-1'], 'a percent sign is a character');
      assert.deepEqual(await ids('q=a_b'), ['b-1'], 'an underscore is a character');
      assert.deepEqual(await ids('project=other'), ['b-1']);
      assert.deepEqual(await ids('agent=claude'), ['c-1', 'a-1']);
      assert.deepEqual(await ids('result=no-changes'), ['c-1']);
      assert.deepEqual(await ids('by=hand'), ['c-1', 'b-1']);
      assert.deepEqual(await ids('by=queue'), ['a-1']);
      assert.deepEqual(await ids('queue=2'), ['a-1']);
      assert.deepEqual(await ids('queue=3'), []);
      assert.deepEqual(await ids('since=2026-12-20T02:00:00.000Z&until=2026-12-20T04:00:00.000Z'), ['c-1', 'b-1']);
      assert.deepEqual(await ids('project=sample&result=finished&agent=claude'), ['a-1']);
    } finally {
      store.close();
    }
  });

  it('refuses what it does not know, and asks for a sign-in', async () => {
    const { store } = filled();
    try {
      await served(store, async (base) => {
        for (const q of [
          'result=maybe',
          'limit=0',
          'limit=x',
          'queue=x',
          'since=yesterday',
          'by=me',
          'other=1',
          'before=zz',
          `q=${'x'.repeat(201)}`,
        ])
          assert.equal((await fetch(`${base}/runs?${q}`, { headers })).status, 400, q);
        assert.equal((await fetch(`${base}/runs`)).status, 401);
      });
    } finally {
      store.close();
    }
  });

  it('a page fits between the processes whatever its characters, and the rest follows', () => {
    const db = new DatabaseSync(':memory:');
    const history = new CodingJobHistory(db);
    const odd = '\u0001'.repeat(1000);
    for (let i = 0; i < 50; i++) {
      const id = `x-${String(i).padStart(2, '0')}`;
      history.begin(
        {
          jobId: id,
          worktreeJob: id,
          repoId: 'sample',
          agent: 'claude',
          model: null,
          stepId: null,
          started: '2026-12-21T00:00:00.000Z',
          state: 'running',
        },
        { title: odd },
      );
      history.end(id, { state: 'failed', result: 'failed', detail: odd });
    }
    let count = 0;
    let before: string | undefined;
    do {
      const page = history.page({ limit: 50, ...(before ? { before } : {}) });
      assert.ok(page.runs.length);
      assert.ok(Buffer.byteLength(JSON.stringify(page)) < MAX_FRAME_BYTES - 1000);
      count += page.runs.length;
      before = page.next;
    } while (before);
    assert.equal(count, 50);
    assert.ok(Buffer.byteLength(JSON.stringify(history.newest(20))) < MAX_FRAME_BYTES - 1000);
    db.close();
  });

  it('the nervous process takes the same questions', () => {
    assert.ok('coding.runs' in methodSchemas);
  });
});

describe('F-216-T06: a history that cannot be written', () => {
  it('never changes the job', async () => {
    const s = open(newDb(), async (_w, say) => (say.out('words\n'), {}));
    try {
      s.store.db.exec('DROP TABLE coding_run_actions; DROP TABLE coding_run_logs; DROP TABLE coding_runs');
      const id = s.start();
      assert.equal((await s.store.codingJobs!.settled(id))?.status, 'completed');
      assert.deepEqual(
        s.store.codingJobs!.list().map((j) => [j.jobId, j.state]),
        [[id, 'completed']],
      );
      assert.equal(s.store.codingJobs!.output(id, 0)?.text, 'words\n');
    } finally {
      s.store.close();
    }
  });
});

describe(
  'B-591-T02: a stopped job keeps reported tokens as incomplete and records nothing-reported as unknown',
  { skip: process.platform === 'win32' && 'process groups are POSIX-only' },
  () => {
    type UsageRow = { coverage?: string; outcome?: string };
    const fakeBin = (stdout: string, sleepMs = 30_000, startMs = 0) => {
      const dir = mkdtempSync(join(root, 'fake-bin-'));
      const bin = join(dir, 'agent');
      writeFileSync(
        bin,
        `#!/usr/bin/env node\n${startMs ? `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${startMs});` : ''}\nprocess.stdout.write(${JSON.stringify(stdout)});\nsetTimeout(() => process.exit(0), ${sleepMs});\n`,
      );
      chmodSync(bin, 0o755);
      return bin;
    };
    const usageDir = () => join(mkdtempSync(join(realpathSync(tmpdir()), 'nerv-b591-usage-')), 'store');
    const waitOut = async (jobs: CodingJobs, jobId: string, needle: string) => {
      for (const end = Date.now() + 10_000; !jobs.output(jobId, 0)?.text.includes(needle) && Date.now() < end;)
        await new Promise((r) => setTimeout(r, 20));
    };
    const usageEnd = (usage: string) =>
      readdirSync(join(usage, 'jobs'))
        .map((f) => JSON.parse(readFileSync(join(usage, 'jobs', f), 'utf8')) as UsageRow)
        .find((j) => j.coverage);

    it('keeps reported tokens on a cancelled claude job across history, page, inbox and ledger', async () => {
      const base = {
        input_tokens: 100,
        output_tokens: 5,
        cache_read_input_tokens: 800,
        cache_creation_input_tokens: 50,
      };
      const msg = (usage: Record<string, number>, text: string) =>
        JSON.stringify({ type: 'assistant', message: { id: 'm1', usage, content: [{ type: 'text', text }] } });
      const bin = fakeBin([msg(base, 'first'), msg({ ...base, output_tokens: 50 }, 'ready-now')].join('\n') + '\n');
      const usage = usageDir();
      const store = new Store(newDb());
      const inbox: string[] = [];
      try {
        store.codingJobs = new CodingJobs({
          db: store.db,
          allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
          runnerFor: () => createAgentRunner('claude', { bin, timeoutMs: 60_000, stopGraceMs: 300 }),
          usageStore: () => usage,
          notify: (m) => inbox.push(m),
        });
        const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
        const { jobId } = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
        await waitOut(store.codingJobs, jobId, 'ready-now');
        store.codingJobs.stop(jobId);
        const settled = await store.codingJobs.settled(jobId);
        assert.equal(settled?.status, 'cancelled');
        assert.equal(settled?.spend.tokens, 1000);
        assert.match(settled?.testResult.summary ?? '', /may be incomplete/);

        const [run] = (await runsOf(store, `?run=${jobId}`)).runs;
        assert.equal(run!.result, 'stopped');
        assert.deepEqual(run!.spend, { tokens: 1000, costUsd: 0 });
        assert.match(run!.detail ?? '', /may be incomplete/);
        const costTile = jobFacts(run!, 'en')[4]!;
        assert.equal(costTile.value, 'Subscription');
        assert.equal(costTile.detail, '1k tokens · Claude');
        const cells = jobCells(run!, 'en', { now: new Date() });
        assert.equal(cells.tokens, '1k');
        assert.match(cells.why, /may be incomplete/);
        assert.match(inbox[0] ?? '', /1000 tokens/);
        assert.match(inbox[0] ?? '', /may be incomplete/);

        assert.equal(readdirSync(join(usage, 'events')).length, 1);
        const finished = usageEnd(usage);
        assert.deepEqual([finished?.coverage, finished?.outcome], ['partial', 'interrupted']);
      } finally {
        store.close();
        rmSync(join(usage, '..'), { recursive: true, force: true });
      }
    });

    it('records a cancelled job that reported nothing as unknown across history, page, inbox and ledger', async () => {
      const bin = fakeBin('working\n');
      const usage = usageDir();
      const store = new Store(newDb());
      const inbox: string[] = [];
      try {
        store.codingJobs = new CodingJobs({
          db: store.db,
          allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
          runnerFor: () => createAgentRunner('claude', { bin, timeoutMs: 60_000, stopGraceMs: 300 }),
          usageStore: () => usage,
          notify: (m) => inbox.push(m),
        });
        const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
        const { jobId } = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
        await waitOut(store.codingJobs, jobId, 'working');
        store.codingJobs.stop(jobId);
        const settled = await store.codingJobs.settled(jobId);
        assert.equal(settled?.status, 'cancelled');
        assert.equal(settled?.spend.tokensUnknown, true);

        const [listed] = store.codingJobs.list();
        assert.equal(listed!.spend, undefined);
        assert.equal(jobLines(listed!, Date.now(), 'en').cost, 'Claude subscription');

        const [run] = (await runsOf(store, `?run=${jobId}`)).runs;
        assert.equal(run!.result, 'stopped');
        assert.equal(run!.spend, undefined);
        assert.equal(jobFacts(run!, 'en')[4]!.value, 'not known');
        assert.equal(jobCells(run!, 'en', { now: new Date() }).tokens, 'not known');
        assert.match(inbox[0] ?? '', /tokens unknown/);
        assert.doesNotMatch(inbox[0] ?? '', /\b0 tokens\b/);

        assert.equal(readdirSync(join(usage, 'events')).length, 0);
        const finished = usageEnd(usage);
        assert.deepEqual([finished?.coverage, finished?.outcome], ['unavailable', 'interrupted']);
      } finally {
        store.close();
        rmSync(join(usage, '..'), { recursive: true, force: true });
      }
    });

    it('keeps codex turns on timeout and keeps completed claude jobs unchanged', async () => {
      const codexBin = fakeBin(
        JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 120, output_tokens: 30 } }) + '\n',
        30_000,
        // As on a busy Mac: the agent is slow to start.
        600,
      );
      const claudeBin = fakeBin(
        JSON.stringify({
          type: 'result',
          is_error: false,
          result: 'all set',
          session_id: 's1',
          total_cost_usd: 0.25,
          usage: { input_tokens: 80, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        }) + '\n',
        0,
      );
      const store = new Store(newDb());
      const inbox: string[] = [];
      try {
        store.codingJobs = new CodingJobs({
          db: store.db,
          allowlist: () => [{ id: 'sample', localPath: repo, defaultBranch: 'main' }],
          runnerFor: (agent) =>
            agent === 'codex'
              ? limitWhenSeen(
                  createAgentRunner('codex', { bin: codexBin, timeoutMs: LONG_LIMIT_MS, stopGraceMs: 300 }),
                  (seen) => seen.includes('turn.completed'),
                )
              : createAgentRunner('claude', { bin: claudeBin, timeoutMs: 10_000 }),
          notify: (m) => inbox.push(m),
        });
        const sortie = store.ledger.openSortie('owner', 'x', 'trusted');
        const timed = store.codingJobs.start({ repoId: 'sample', agent: 'codex', prompt: 'p' }, sortie);
        await store.codingJobs.settled(timed.jobId);
        const [timedRun] = (await runsOf(store, `?run=${timed.jobId}`)).runs;
        assert.deepEqual(timedRun!.spend, { tokens: 150, costUsd: 0 });
        assert.match(timedRun!.detail ?? '', /may be incomplete/);

        const done = store.codingJobs.start({ repoId: 'sample', agent: 'claude', prompt: 'p' }, sortie);
        const res = await store.codingJobs.settled(done.jobId);
        assert.equal(res?.status, 'completed');
        assert.equal(res?.spend.tokens, 100);
        assert.equal(res?.spend.costUsd, 0.25);
        assert.equal(res?.testResult.summary, 'all set');
        assert.doesNotMatch(inbox[1] ?? '', /incomplete|unknown/);
      } finally {
        store.close();
      }
    });
  },
);
