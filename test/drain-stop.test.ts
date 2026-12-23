// F-226-T02: a drain reaches Telegram once and its end once, outside the watch's quiet hours; a lifecycle stop or
// uninstall and `nerv service stop` drain like `nerv update` instead of refusing while coding jobs run (owner
// 2026-12-14). Running agent work is never killed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { OWNER_SOURCE, Store } from '../src/store.ts';
import { activeDrain, clearDrain, EvaDrainingError, EvaJobs, requestDrain } from '../src/eva-jobs.ts';
import { applyDrained, lifecycleDrained } from '../src/update-drain.ts';
import { PROMOTION_MARKER_FILE } from '../src/coordinator-promote.ts';
import { spawnSync } from 'node:child_process';
import { serviceCommand } from '../src/service.ts';
import {
  applyService,
  liveDatabase,
  planService,
  runningAgentJobs,
  type ServicePlan,
} from '../src/node-lifecycle-execution.ts';
import { serviceFixture } from './mac-service-fixture.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

function notices(language: 'en' | 'it' = 'en') {
  const home = mkdtempSync(join(tmpdir(), 'nerv-drain-notice-'));
  const config = {
    port: 4317,
    language,
    timeZone: 'UTC',
    base: { id: 'FIXTURE-01', name: 'Fixture' },
    models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'fixture-default' } },
    watch: { triggers: [] as never[] } as { triggers: never[]; quietHours?: { from: string; until: string } },
  };
  const save = () => writeFileSync(join(home, 'config.json'), JSON.stringify(config));
  save();
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const jobs = new EvaJobs(store.db);
  const sortie = store.ledger.openSortie(OWNER_SOURCE, 'drain', 'trusted');
  const briefs = () =>
    (
      store.db.prepare("SELECT message FROM deliveries WHERE kind='brief' ORDER BY rowid").all() as {
        message: string;
      }[]
    )
      .map((r) => r.message)
      .filter((m) => /drain|svuot/i.test(m));
  return {
    store,
    jobs,
    sortie,
    config,
    save,
    briefs,
    done: () => {
      store.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

describe('F-226-T02: the drain on Telegram', () => {
  it('a drain waiting for a job is told once (job, latest time, how to cancel), and its end once', () => {
    const f = notices();
    try {
      f.jobs.begin({ id: 'job-a', sortieId: f.sortie, key: 'coding:nerv', hash: 'h' }, new Date());
      requestDrain(f.store.db, 'update');
      f.store.watchPoll();
      f.store.watchPoll();
      assert.equal(f.briefs().length, 1, f.briefs().join('\n'));
      assert.match(f.briefs()[0]!, /draining for an update/);
      assert.match(f.briefs()[0]!, /job-a/);
      assert.match(f.briefs()[0]!, /\d\d:\d\d/);
      assert.match(f.briefs()[0]!, /nerv update --cancel-drain/);
      clearDrain(f.store.db);
      f.store.watchPoll();
      f.store.watchPoll();
      assert.equal(f.briefs().length, 2);
      assert.match(f.briefs()[1]!, /no longer draining/);
    } finally {
      f.done();
    }
  });

  it('in Italian when the owner speaks Italian', () => {
    const f = notices('it');
    try {
      f.jobs.begin({ id: 'job-a', sortieId: f.sortie, key: 'coding:nerv', hash: 'h' });
      requestDrain(f.store.db, 'stop');
      f.store.watchPoll();
      clearDrain(f.store.db);
      f.store.watchPoll();
      assert.equal(f.briefs().length, 2, f.briefs().join('\n'));
      assert.match(f.briefs()[0]!, /svuota.*job-a.*nerv update --cancel-drain/s);
      assert.match(f.briefs()[1]!, /non .* più/);
    } finally {
      f.done();
    }
  });

  it('waits out the watch quiet hours, then tells it once', () => {
    const f = notices();
    try {
      const m = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
      const hhmm = (x: number) =>
        `${String(Math.floor((((x % 1440) + 1440) % 1440) / 60)).padStart(2, '0')}:${String((((x % 1440) + 1440) % 1440) % 60).padStart(2, '0')}`;
      f.config.watch.quietHours = { from: hhmm(m - 30), until: hhmm(m + 30) };
      f.save();
      f.jobs.begin({ id: 'job-a', sortieId: f.sortie, key: 'coding:nerv', hash: 'h' });
      requestDrain(f.store.db, 'update');
      f.store.watchPoll();
      assert.deepEqual(f.briefs(), [], 'nothing during quiet hours');
      delete f.config.watch.quietHours;
      f.save();
      f.store.watchPoll();
      f.store.watchPoll();
      assert.equal(f.briefs().length, 1);
    } finally {
      f.done();
    }
  });

  it('a drain with no job to wait for says nothing', () => {
    const f = notices();
    try {
      requestDrain(f.store.db, 'update');
      f.store.watchPoll();
      clearDrain(f.store.db);
      f.store.watchPoll();
      assert.deepEqual(f.briefs(), []);
    } finally {
      f.done();
    }
  });
});

/** The fixture service with the real read of running coding jobs from its live database, as the hosts have. */
function lifecycle() {
  const f = serviceFixture();
  const inspect = f.host.inspect;
  f.host.inspect = async () => {
    const o = await inspect();
    const db = liveDatabase(f.data);
    try {
      const agentJobs = runningAgentJobs(db);
      return { ...o, ...(agentJobs.length ? { agentJobs } : {}) };
    } finally {
      db.close();
    }
  };
  const db = new DatabaseSync(f.data);
  const jobs = new EvaJobs(db);
  return {
    f,
    db,
    jobs,
    done: () => {
      db.close();
      f.close();
    },
  };
}

async function installed(f: ReturnType<typeof serviceFixture>) {
  const install = await planService(f.host, 'install');
  assert.equal((await applyService(f.host, install, install.digest)).state, 'completed');
  f.setManager(true);
}

describe('F-226-T02: the join, a lifecycle stop across the drain and the job start gate', () => {
  it(
    'inspect waits for the running job, apply holds the drain through the stop, and jobs start again after',
    supported,
    async () => {
      const l = lifecycle();
      try {
        await installed(l.f);
        l.jobs.begin({ id: 'running-job', sortieId: 's', key: 'coding:nerv', hash: 'h' });
        assert.match(
          (await planService(l.f.host, 'stop')).blockers.join(' '),
          /running-job/,
          'without the drain: refused',
        );
        let polls = 0;
        const plan = await lifecycleDrained(l.f.host.context.home, 'stop', () => planService(l.f.host, 'stop'), {
          sleep: async () => {
            polls++;
            assert.throws(
              () => l.jobs.begin({ id: 'new-job', sortieId: 's', key: 'coding:other', hash: 'h' }),
              EvaDrainingError,
            );
            // The job ends on its own: the stop never kills it.
            l.jobs.finish('running-job', 'completed');
          },
        });
        assert.equal(polls, 1);
        assert.deepEqual(plan.blockers, []);
        const during: boolean[] = [];
        l.f.setBeforeCommand(() => {
          during.push(!!activeDrain(l.db));
          assert.throws(
            () => l.jobs.begin({ id: 'late-job', sortieId: 's', key: 'coding:x', hash: 'h' }),
            EvaDrainingError,
          );
        });
        const receipt = await lifecycleDrained(l.f.host.context.home, 'stop', () =>
          applyService(l.f.host, plan as ServicePlan, plan.digest),
        );
        assert.equal(receipt.state, 'completed', JSON.stringify(receipt));
        assert.deepEqual(during, [true], 'draining while the service is unregistered');
        assert.equal(activeDrain(l.db), undefined, 'the drain ends with the stop');
        assert.equal(l.jobs.receipt('running-job')!.state, 'completed');
        assert.equal(l.jobs.begin({ id: 'after', sortieId: 's', key: 'coding:y', hash: 'h' }).state, 'running');
      } finally {
        l.done();
      }
    },
  );

  it("F-249-T05: a job that runs at the stop is named in the last look's own words", supported, async () => {
    const l = lifecycle();
    try {
      await installed(l.f);
      const plan = await planService(l.f.host, 'stop');
      const inspect = l.f.host.inspect;
      let looks = 0;
      l.f.host.inspect = async () => {
        if (++looks === 2) l.jobs.begin({ id: 'late', sortieId: 's', key: 'coding:nerv', hash: 'h' });
        return inspect();
      };
      const receipt = await applyService(l.f.host, plan, plan.digest, undefined, () => ['Un job di coding: late.']);
      assert.deepEqual([receipt.state, receipt.recovery], ['refused', ['Un job di coding: late.']]);
    } finally {
      l.done();
    }
  });

  it('F-249-T05: a reason found right before the stop refuses it: nothing is unregistered', supported, async () => {
    const l = lifecycle();
    try {
      await installed(l.f);
      const commands: string[] = [];
      l.f.setBeforeCommand(() => void commands.push('command'));
      const refuse = await planService(l.f.host, 'stop');
      const held = await applyService(l.f.host, refuse, refuse.digest, undefined, () => ['gmail.send still runs.']);
      assert.deepEqual([held.state, held.recovery, commands], ['refused', ['gmail.send still runs.'], []]);
      const plan = await planService(l.f.host, 'stop');
      const receipt = await applyService(l.f.host, plan, plan.digest, undefined, () => []);
      assert.deepEqual([receipt.state, commands.length], ['completed', 1]);
    } finally {
      l.done();
    }
  });

  it(
    'a job past its time limit refuses the stop: nothing is stopped and the job is not killed',
    supported,
    async () => {
      const l = lifecycle();
      try {
        await installed(l.f);
        l.jobs.begin(
          { id: 'stuck-job', sortieId: 's', key: 'coding:nerv', hash: 'h' },
          new Date(Date.now() - 3 * 3600_000),
        );
        let ran = false;
        await assert.rejects(
          lifecycleDrained(l.f.host.context.home, 'uninstall', async () => (ran = true), { sleep: async () => {} }),
          /past their time limit: stuck-job.*Nothing was stopped/s,
        );
        assert.equal(ran, false);
        assert.equal(l.jobs.receipt('stuck-job')!.state, 'running');
        assert.equal(activeDrain(l.db), undefined);
      } finally {
        l.done();
      }
    },
  );

  it('start and install do not drain', supported, async () => {
    const l = lifecycle();
    try {
      l.jobs.begin({ id: 'running-job', sortieId: 's', key: 'coding:nerv', hash: 'h' });
      let drained: boolean | undefined;
      await lifecycleDrained(l.f.host.context.home, 'start', async () => (drained = !!activeDrain(l.db)), {
        sleep: async () => assert.fail('no wait'),
      });
      assert.equal(drained, false);
    } finally {
      l.done();
    }
  });
});

describe('F-226-T02: nerv service stop drains', () => {
  it('stop and uninstall wait for the running job with no new one starting; status does not', supported, async () => {
    const l = lifecycle();
    try {
      l.jobs.begin({ id: 'running-job', sortieId: 's', key: 'coding:nerv', hash: 'h' });
      const calls: string[] = [];
      const run = (action: string) => {
        calls.push(`${action} draining=${!!activeDrain(l.db)} jobs=${runningAgentJobs(l.db).length}`);
      };
      await serviceCommand('status', l.f.host.context.home, run, { sleep: async () => assert.fail('no wait') });
      await serviceCommand('stop', l.f.host.context.home, run, {
        sleep: async () => void l.jobs.finish('running-job', 'completed'),
      });
      assert.deepEqual(calls, ['status draining=false jobs=1', 'stop draining=true jobs=0']);
      assert.equal(activeDrain(l.db), undefined);
    } finally {
      l.done();
    }
  });
});

/** The pid of a process that has exited. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  return Number(r.stdout);
}

describe('F-226-T02 review: what a drain does not wait for', () => {
  it(
    'a job whose runner has stopped never finishes, so nerv service stop does not wait for it',
    supported,
    async () => {
      const l = lifecycle();
      try {
        l.db
          .prepare(
            "INSERT INTO eva_jobs(id,sortie_id,lock_key,hash,state,started,runner,runner_started) VALUES('orphan','s','coding:nerv','h','running',?,?,'')",
          )
          .run(new Date().toISOString(), deadPid());
        let stopped = false;
        await serviceCommand('stop', l.f.host.context.home, () => void (stopped = true), {
          sleep: async () => assert.fail('no wait for a job nobody runs'),
        });
        assert.equal(stopped, true);
      } finally {
        l.done();
      }
    },
  );

  it('nerv service stop during an unfinished promotion opens no database', supported, async () => {
    const l = lifecycle();
    try {
      l.jobs.begin({ id: 'running-job', sortieId: 's', key: 'coding:nerv', hash: 'h' });
      writeFileSync(join(l.f.host.context.home, PROMOTION_MARKER_FILE), '{}');
      let draining: boolean | undefined;
      await serviceCommand('stop', l.f.host.context.home, () => void (draining = !!activeDrain(l.db)), {
        sleep: async () => assert.fail('no drain mid-promotion'),
      });
      assert.equal(draining, false);
    } finally {
      l.done();
    }
  });

  it('applying a stop plan again returns its receipt without a drain', supported, async () => {
    const l = lifecycle();
    try {
      await installed(l.f);
      const plan = await planService(l.f.host, 'stop');
      const first = await applyDrained(l.f.host, plan, plan.digest);
      assert.equal(first.state, 'completed');
      l.jobs.begin({ id: 'running-job', sortieId: 's', key: 'coding:nerv', hash: 'h' });
      const again = await applyDrained(l.f.host, plan, plan.digest, { sleep: async () => assert.fail('no wait') });
      assert.deepEqual(again, first);
    } finally {
      l.done();
    }
  });
});
