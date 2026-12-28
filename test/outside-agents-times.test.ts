// F-276-T01: agents outside the queues keep their times. One with no step or with several steps registers by a name, two on
// one step stand side by side, and a start, an end and how it ended stay 30 days. Invented data only, a fake clock.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { agentRunLine } from '../src/outside-agents.ts';
import { pruneRetention } from '../src/retention.ts';
import { agentLabel, runningAgents } from '../src/running-agents.ts';
import { Store } from '../src/store.ts';
import { databasePath } from '../src/config.ts';
import { rehearseUpgrade } from '../src/upgrade-rehearsal.ts';

const T0 = new Date('2031-06-15T10:00:00.000Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const days = (n: number) => at(n * 24 * 60);
const inHome = (work: (home: string, store: Store) => void | Promise<void>) => async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-outside-times-'));
  const store = new Store(databasePath(home));
  try {
    await work(home, store);
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
};

describe('F-276-T01 outside agents keep their times', () => {
  it(
    'two agents on one step do not overwrite or end each other',
    inHome((_home, store) => {
      const agents = store.outsideAgents();
      agents.start('beta:F-002-T01', 'builds it', null, at(0), 'Builder');
      agents.start('beta:F-002-T01', 'reviews it', 7, at(1), 'Reviewer');
      agents.start('beta:F-002-T01', 'reads it', null, at(2));
      assert.deepEqual(
        agents.running(at(3)).map((a) => [a.agent, a.stepId, a.what]),
        [
          ['Builder', 'F-002-T01', 'builds it'],
          ['Reviewer', 'F-002-T01', 'reviews it'],
          ['external', 'F-002-T01', 'reads it'],
        ],
      );
      assert.equal(new Set(agents.running(at(3)).map((a) => a.jobId)).size, 3);
      // A second one without a name cannot be told from the first: it is refused, and the first stays as it was.
      assert.throws(() => agents.start('beta:F-002-T01', 'also reads', null, at(3)), /--name/);
      agents.end({ name: 'Reviewer' }, 'finished', at(4));
      agents.end('beta:F-002-T01', 'stopped', at(5));
      // Its step alone never ends an agent that has a name.
      assert.throws(() => agents.end('beta:F-002-T01', 'finished', at(6)), /already ended/);
      assert.deepEqual(
        agents.running(at(6)).map((a) => a.agent),
        ['Builder'],
      );
    }),
  );

  it(
    'an agent with no step is named by its name; with several steps it leaves one record each',
    inHome((_home, store) => {
      const agents = store.outsideAgents();
      agents.start(null, 'reads the logs', null, at(0), 'Reader');
      assert.deepEqual(runningAgents(agents.running(at(1))).map(agentLabel), ['Reader: reads the logs']);
      agents.start('beta:F-002-T01', 'fixes the menu', 7, at(10), 'Reader');
      agents.start('beta:F-002-T02', 'fixes the list', null, at(20), 'Reader');
      assert.deepEqual(
        agents.running(at(21)).map((a) => a.stepId),
        ['F-002-T02'],
      );
      agents.end({ name: 'Reader' }, 'failed', at(30));
      assert.deepEqual(
        agents.history(at(0), at(31)).map((r) => [r.step, r.since, r.ended, r.how]),
        [
          [null, at(0).toISOString(), at(10).toISOString(), 'next'],
          ['beta:F-002-T01', at(10).toISOString(), at(20).toISOString(), 'next'],
          ['beta:F-002-T02', at(20).toISOString(), at(30).toISOString(), 'failed'],
        ],
      );
      assert.throws(() => agents.start(null, 'has neither', null, at(31)), /--name/);
    }),
  );

  it(
    'a lost beat reads "not heard from since", never "finished", also when its name starts again',
    inHome((_home, store) => {
      const agents = store.outsideAgents();
      agents.start(null, 'reads the logs', null, at(0), 'Reader');
      agents.beat({ name: 'Reader' }, at(5));
      assert.equal(agents.history(at(0), at(34))[0]!.how, 'running');
      const lost = agents.history(at(0), at(35))[0]!;
      assert.deepEqual([lost.how, lost.ended, lost.heard], ['lost', null, at(5).toISOString()]);
      const line = agentRunLine(lost, at(35));
      assert.match(line, /not heard from since/);
      assert.doesNotMatch(line, /finished|ended/);
      agents.start(null, 'reads them again', null, at(60), 'Reader');
      agents.end({ name: 'Reader' }, 'finished', at(70));
      assert.deepEqual(
        agents.history(at(0), at(71)).map((r) => r.how),
        ['lost', 'finished'],
      );
    }),
  );

  it('the end after a restart of NERV closes the same record', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-outside-times-'));
    try {
      const before = new Store(databasePath(home));
      before.outsideAgents().start(null, 'reads the logs', null, at(0), 'Reader');
      before.close();
      const after = new Store(databasePath(home));
      after.outsideAgents().end({ name: 'Reader' }, 'finished', at(12));
      const [run, ...rest] = after.outsideAgents().history(at(0), at(13));
      after.close();
      assert.equal(rest.length, 0);
      assert.deepEqual([run!.since, run!.ended, run!.how], [at(0).toISOString(), at(12).toISOString(), 'finished']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it(
    'the night deletes a record 30 days after its end or its last beat, and leaves a running one',
    inHome(async (_home, store) => {
      const agents = store.outsideAgents();
      agents.start(null, 'ended', null, at(0), 'Ended');
      agents.end({ name: 'Ended' }, 'finished', at(5));
      agents.start(null, 'lost', null, at(0), 'Lost');
      agents.start(null, 'long', null, at(0), 'Long');
      agents.beat({ name: 'Long' }, days(30));
      const names = () => agents.history(at(0), days(31)).map((r) => r.name);
      await pruneRetention(store.db, days(29.9));
      assert.deepEqual(names(), ['Ended', 'Lost', 'Long']);
      await pruneRetention(store.db, new Date(days(30).getTime() + 10 * 60_000));
      assert.deepEqual(names(), ['Long']);
    }),
  );

  it(
    'the night deletes the rows of the older table after 30 days too, and the table stays',
    inHome(async (_home, store) => {
      store.db.exec(
        'CREATE TABLE outside_agents(step TEXT PRIMARY KEY, runner TEXT NOT NULL, what TEXT NOT NULL, pr INTEGER, since TEXT NOT NULL, beat TEXT NOT NULL)',
      );
      const old = store.db.prepare('INSERT INTO outside_agents VALUES(?,?,?,?,?,?)');
      old.run('beta:F-002-T01', 'external', 'old', null, at(0).toISOString(), at(0).toISOString());
      old.run('beta:F-002-T02', 'external', 'new', null, at(0).toISOString(), days(5).toISOString());
      await pruneRetention(store.db, days(31));
      assert.deepEqual(
        store.db
          .prepare('SELECT what FROM outside_agents')
          .all()
          .map((r) => r.what),
        ['new'],
      );
    }),
  );

  it(
    'a late end or beat never reaches an older, lost record',
    inHome((_home, store) => {
      const agents = store.outsideAgents();
      const how = () => agents.history(at(0), at(100)).map((r) => [r.how, r.heard]);
      for (const [step, name] of [
        [null, 'Reader'],
        ['beta:F-002-T01', null],
      ] as const) {
        agents.start(step, 'first', null, at(0), name);
        agents.start(step, 'second', null, at(60), name);
        agents.end({ step, name }, 'finished', at(65));
        const before = how();
        assert.throws(() => agents.end({ step, name }, 'finished', at(66)), /ended/);
        assert.throws(() => agents.beat({ step, name }, at(66)), /ended/);
        assert.deepEqual(how(), before);
      }
      assert.deepEqual(
        how().map(([h]) => h),
        ['lost', 'lost', 'finished', 'finished'],
      );
      // An end for a step that the name has left is not the end of what it does now.
      agents.start('beta:F-002-T01', 'third', null, at(70), 'Reader');
      agents.start('beta:F-002-T02', 'fourth', null, at(75), 'Reader');
      assert.throws(() => agents.end({ step: 'beta:F-002-T01', name: 'Reader' }, 'finished', at(76)), /No agent/);
      assert.equal(agents.running(at(77))[0]!.what, 'fourth');
    }),
  );

  it(
    'what an agent says is one line, cut, with its secrets hidden before the cut',
    inHome((_home, store) => {
      const agents = store.outsideAgents();
      const secret = 'ghp_' + 'A1b2'.repeat(10);
      const parts = [secret.slice(0, 20), secret.slice(20)];
      agents.start(null, `reads\n\u001b[31m ${'x'.repeat(170)} ${secret}`, null, at(0), 'Long');
      agents.start(null, `uses ${secret}`, null, at(0), 'Short');
      // A hidden character or a line break inside a secret does not keep it from being seen.
      for (const [n, between] of ['\u200b', '\u00ad', '\u2060', '\u034f', '\n', '\r\n', '\u0007', '\u2028'].entries())
        agents.start(null, `uses ${parts.join(between)} now`, null, at(0), `Hidden ${n}`);
      const kept = JSON.stringify(store.db.prepare('SELECT * FROM outside_agent_runs').all());
      assert.doesNotMatch(kept, /ghp_|A1b2|\\n|\\u001b/);
      assert.ok(agents.history(at(0), at(1)).every((r) => r.what.length > 0 && r.what.length <= 200));
      // Two lines without a secret stay two words, and a cut leaves no half of an emoji.
      agents.start(null, `reads\nthe logs ${'x'.repeat(184)}\u{1F680}`, null, at(1), 'Lines');
      const lines = agents.history(at(1), at(1)).at(-1)!.what;
      assert.match(lines, /^reads the logs x+$/);
      assert.equal(lines.length, 199);
    }),
  );

  it(
    'a name or a step that is too long or holds a secret is refused, and the refusal does not repeat it',
    inHome((_home, store) => {
      const agents = store.outsideAgents();
      const secret = 'ghp_' + 'A1b2'.repeat(10);
      agents.start(null, 'reads', null, at(0), 'y'.repeat(60));
      for (const [step, name] of [
        [null, 'y'.repeat(61)],
        [null, secret],
        [null, `Reader ${secret}`],
        [`beta:F-${'1'.repeat(200)}`, null],
        ['beta:sk-ant-api03-' + 'A1b2'.repeat(10), null],
      ] as const)
        for (const call of [
          () => agents.start(step, 'reads', null, at(0), name),
          () => agents.beat({ step, name }, at(1)),
          () => agents.end({ step, name }, 'finished', at(1)),
        ])
          assert.throws(call, (e: Error) => /at most|secret/.test(e.message) && !/A1b2|1111/.test(e.message));
      assert.equal(agents.history(at(0), at(1)).length, 1);
    }),
  );

  it('the table is there as the Store opens, and a claim of the older table goes on in it', () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-outside-times-'));
    const path = databasePath(home);
    const tables = () => {
      const db = new DatabaseSync(path);
      const names = db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'outside_agent%' ORDER BY name").all();
      db.close();
      return names.map((r) => r.name);
    };
    try {
      new Store(path).close();
      assert.deepEqual(tables(), ['outside_agent_runs']);
      const older = new DatabaseSync(path);
      older.exec(
        'DROP TABLE outside_agent_runs;' +
          'CREATE TABLE outside_agents(step TEXT PRIMARY KEY, runner TEXT NOT NULL, what TEXT NOT NULL, pr INTEGER, since TEXT NOT NULL, beat TEXT NOT NULL)',
      );
      older
        .prepare('INSERT INTO outside_agents VALUES(?,?,?,?,?,?)')
        .run('beta:F-002-T01', 'external', 'reviews it', 7, at(0).toISOString(), at(1).toISOString());
      older.close();
      const store = new Store(path);
      store.outsideAgents().end('beta:F-002-T01', 'finished', at(2));
      const [run] = store.outsideAgents().history(at(0), at(3));
      store.close();
      assert.deepEqual([run!.step, run!.what, run!.pr, run!.how], ['beta:F-002-T01', 'reviews it', 7, 'finished']);
      // The older table stays, also for a NERV that goes back a version, and its rows are taken over once.
      assert.deepEqual(tables(), ['outside_agent_runs', 'outside_agents']);
      const again = new Store(path);
      assert.equal(again.outsideAgents().history(at(0), at(3)).length, 1);
      again.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it(
    'the trial an update makes on a copy of the data accepts the older table',
    { skip: process.platform === 'win32' },
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-outside-update-')));
      const backup = join(root, 'backup');
      mkdirSync(backup, { mode: 0o700 });
      try {
        const store = new Store(join(root, 'live.sqlite'));
        store.db.exec(
          'DROP TABLE outside_agent_runs;' +
            'CREATE TABLE outside_agents(step TEXT PRIMARY KEY, runner TEXT NOT NULL, what TEXT NOT NULL, pr INTEGER, since TEXT NOT NULL, beat TEXT NOT NULL);' +
            `INSERT INTO outside_agents VALUES('beta:F-002-T01', 'external', 'reviews it', 7, '${at(0).toISOString()}', '${at(1).toISOString()}');`,
        );
        store.db.prepare('VACUUM INTO ?').run(join(backup, 'database.sqlite'));
        store.close();
        chmodSync(join(backup, 'database.sqlite'), 0o600);
        assert.deepEqual((await rehearseUpgrade(backup)).blockers, []);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  it(
    'the command takes a name in place of a step, says how it ended and lists the last day',
    inHome(async (home) => {
      const cli = (...args: string[]) =>
        new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
          execFile(
            process.execPath,
            ['src/cli.ts', 'agent', ...args],
            { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' } },
            (error, stdout, stderr) => done({ status: error ? 1 : 0, stdout, stderr }),
          ),
        );
      const started = await cli('start', '--name', 'Reader', '--what', 'reads the logs');
      assert.equal(started.status, 0, started.stderr);
      assert.match((await cli('list')).stdout, /^Reader · reads the logs · .* · running$/m);
      assert.equal((await cli('beat', '--name', 'Reader')).status, 0);
      assert.notEqual((await cli('end', '--name', 'Reader', '--result', 'perfect')).status, 0);
      assert.equal((await cli('end', '--name', 'Reader', '--result', 'failed')).status, 0);
      const [run] = JSON.parse((await cli('list', '--json')).stdout) as { name: string; how: string }[];
      assert.deepEqual([run!.name, run!.how], ['Reader', 'failed']);
      assert.notEqual((await cli('end', '--name', 'Reader')).status, 0, 'nothing of that name runs any more');
    }),
  );
});
