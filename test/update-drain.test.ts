// F-226: `nerv update` drains coding jobs instead of refusing while any runs (owner 2026-12-14: "this means i can never
// update while agents running? this can be days potentially"). No new job starts while NERV drains; the running ones
// finish within their time limit; then the update runs and jobs start again. Running agent work is never killed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OWNER_SOURCE, Store } from '../src/store.ts';
import { codingJobArgs } from '../src/coding-job-start.ts';
import { CODING_JOB_TIMEOUT_MS } from '../src/coding-job-runner.ts';
import { activeDrain, clearDrain, EvaDrainingError, EvaJobs, requestDrain } from '../src/eva-jobs.ts';
import { DRAIN_GRACE_MS, drainForUpdate, drainingLine } from '../src/update-drain.ts';
import { executeManualUpdate } from '../src/manual-update.ts';
import {
  agentJobsRunning,
  liveDatabase,
  runningAgentJobs,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';
import { updateArgs } from '../src/update-cli.ts';

const STOP_FIRST = 'Stop the selected service and descendants first.';
const REV = 'c'.repeat(40);

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'nerv-drain-'));
  const dbPath = join(home, 'nerv.sqlite');
  const store = new Store(dbPath);
  return {
    dbPath,
    store,
    jobs: new EvaJobs(store.db),
    sortie: () => store.ledger.openSortie(OWNER_SOURCE, 'drain', 'trusted'),
    open: () => liveDatabase(dbPath, false),
    done: () => {
      store.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** The pid of a process that has exited: a drain it held is stale. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' });
  return Number(r.stdout);
}

describe('F-226: the job start gate', () => {
  it('no coding job starts while NERV drains; once the drain ends, jobs start again', () => {
    const f = fixture();
    try {
      const s = f.sortie();
      requestDrain(f.store.db, 'update');
      assert.throws(
        () => f.jobs.begin({ id: 'j1', sortieId: s, key: 'coding:nerv', hash: 'h' }),
        (e: unknown) => e instanceof EvaDrainingError && /draining for an update/.test(e.message),
      );
      assert.equal(f.jobs.receipt('j1'), undefined, 'a refused start leaves no receipt and holds no lock');
      assert.equal(clearDrain(f.store.db), true);
      assert.equal(f.jobs.begin({ id: 'j1', sortieId: s, key: 'coding:nerv', hash: 'h' }).state, 'running');
    } finally {
      f.done();
    }
  });

  it('a drain whose updater has exited holds nothing', () => {
    const f = fixture();
    try {
      requestDrain(f.store.db, 'update', new Date(), deadPid());
      assert.equal(activeDrain(f.store.db), undefined);
      assert.equal(f.jobs.begin({ id: 'j1', sortieId: f.sortie(), key: 'coding:nerv', hash: 'h' }).state, 'running');
    } finally {
      f.done();
    }
  });

  it('a second live updater cannot take a drain another one holds', () => {
    const f = fixture();
    try {
      requestDrain(f.store.db, 'update', new Date(), process.ppid);
      assert.throws(() => requestDrain(f.store.db, 'update'), /already draining/);
    } finally {
      f.done();
    }
  });

  it('an approval of a coding job card while NERV drains stays pending; a rejection still decides', () => {
    const f = fixture();
    try {
      const sortie = f.sortie();
      const card = f.store.runAction(sortie, {
        tool: 'coding.start_job',
        stage: 'production',
        args: codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'claude' }),
      });
      assert.equal(card.outcome, 'approval');
      requestDrain(f.store.db, 'update');
      assert.throws(() => f.store.decide(card.approvalId!, 'approve', 'owner'), /draining for an update.*pending/s);
      assert.equal(f.store.ledger.pendingApprovals().length, 1, 'the card is neither refused nor used');
      f.store.db.prepare('UPDATE approvals SET expires=? WHERE id=?').run('2000-01-01T00:00:00.000Z', card.approvalId!);
      assert.doesNotThrow(
        () => f.store.decide(card.approvalId!, 'approve', 'owner'),
        'an expired card is not reported as draining',
      );
      assert.equal(f.store.ledger.pendingApprovals().length, 0);
    } finally {
      f.done();
    }
  });
});

/**
 * The lifecycle side as planService sees it: the real `runningAgentJobs` read of the live database and the real refusal
 * text, so the join between the update and the job gate is the one the service has.
 */
function lifecycle(dbPath: string) {
  const order: string[] = [];
  const running = () => {
    const db = liveDatabase(dbPath);
    try {
      return runningAgentJobs(db);
    } finally {
      db.close();
    }
  };
  return {
    order,
    plan: async (_h: ServiceHost, action: 'update' | 'stop' | 'start') => {
      order.push('plan ' + action);
      const jobs = running();
      const stopped = order.includes('apply stop');
      const blockers = [
        ...(action !== 'start' && jobs.length ? [agentJobsRunning(jobs)] : []),
        ...(action === 'update' && !stopped ? [STOP_FIRST] : []),
      ];
      return { action, blockers, digest: 'd'.repeat(64) } as unknown as ServicePlan;
    },
    applyPlan: async (_h: ServiceHost, p: ServicePlan) => {
      order.push('apply ' + p.action);
      // The stop step's own check (B-270-T01): a job running here would refuse the stop.
      if (p.action === 'stop' && running().length) return { state: 'refused' } as unknown as ServiceReceipt;
      return { state: 'completed', digest: p.digest } as unknown as ServiceReceipt;
    },
  };
}

const updateDeps = (f: ReturnType<typeof fixture>, life: ReturnType<typeof lifecycle>, drain: () => unknown) => ({
  resolveUpdate: async () => ({ status: 'update-available', availableRevision: REV }) as never,
  lifecycleHost: () =>
    ({ context: {}, inspect: async () => ({ registration: 'owned', runtime: 'owned' }) }) as unknown as ServiceHost,
  stopFirst: true,
  plan: life.plan,
  applyPlan: life.applyPlan,
  readReceipt: () => ({ state: 'absent' as const }),
  drain: drain as never,
});

describe('F-226: the join, nerv update across the lifecycle and the job start gate', () => {
  it('waits for the running job, refuses new ones meanwhile, then updates and lets jobs start again', async () => {
    const f = fixture();
    try {
      const s = f.sortie();
      f.jobs.begin({ id: 'running-job', sortieId: s, key: 'coding:nerv', hash: 'h' });
      const waits: string[][] = [];
      let polls = 0;
      const life = lifecycle(f.dbPath);
      const result = await executeManualUpdate(
        updateDeps(f, life, () =>
          drainForUpdate({
            open: f.open,
            onWait: (w) => waits.push(w.jobs),
            sleep: async () => {
              polls++;
              if (polls === 1)
                assert.throws(
                  () => f.jobs.begin({ id: 'new-job', sortieId: s, key: 'coding:other', hash: 'h' }),
                  EvaDrainingError,
                  'a job started while draining is refused',
                );
              if (polls === 2) f.jobs.finish('running-job', 'completed');
            },
          }),
        ),
        { revision: REV },
      );
      assert.equal(result.outcome, 'completed', JSON.stringify(result));
      assert.deepEqual(waits[0], ['running-job']);
      assert.ok(life.order.includes('apply stop') && life.order.includes('apply update'), life.order.join(', '));
      assert.equal(f.jobs.receipt('running-job')!.state, 'completed', 'the running job was never stopped');
      assert.equal(activeDrain(f.store.db), undefined, 'the drain ends with the update');
      assert.equal(f.jobs.begin({ id: 'after', sortieId: s, key: 'coding:other', hash: 'h' }).state, 'running');
    } finally {
      f.done();
    }
  });

  it('holds the drain through the stop even when no job runs, so none starts between the plan and the stop', async () => {
    const f = fixture();
    try {
      const life = lifecycle(f.dbPath);
      const seen: boolean[] = [];
      const apply = life.applyPlan;
      life.applyPlan = async (h, p) => {
        seen.push(!!activeDrain(f.store.db));
        return apply(h, p);
      };
      const result = await executeManualUpdate(
        updateDeps(f, life, () => drainForUpdate({ open: f.open, sleep: async () => {} })),
        { revision: REV },
      );
      assert.equal(result.outcome, 'completed');
      assert.deepEqual(seen, [true, true], 'draining during the stop and the update');
      assert.equal(activeDrain(f.store.db), undefined);
    } finally {
      f.done();
    }
  });

  it('a cancelled drain ends the wait: nothing is stopped and jobs start again', async () => {
    const f = fixture();
    try {
      const s = f.sortie();
      f.jobs.begin({ id: 'running-job', sortieId: s, key: 'coding:nerv', hash: 'h' });
      const life = lifecycle(f.dbPath);
      const result = await executeManualUpdate(
        updateDeps(f, life, () =>
          drainForUpdate({
            open: f.open,
            // `nerv update --cancel-drain` from another terminal.
            sleep: async () => void clearDrain(f.store.db),
          }),
        ),
        { revision: REV },
      );
      assert.equal(result.outcome, 'refused');
      assert.match(result.reasons.join(' '), /cancelled/);
      assert.match(result.recovery.join(' '), /Nothing was stopped/);
      assert.ok(!life.order.some((o) => o.startsWith('apply')), life.order.join(', '));
      assert.equal(f.jobs.receipt('running-job')!.state, 'running');
      assert.equal(f.jobs.begin({ id: 'after', sortieId: s, key: 'coding:other', hash: 'h' }).state, 'running');
    } finally {
      f.done();
    }
  });

  it('gives up at the time bound of the running jobs: nothing is stopped and jobs start again', async () => {
    const f = fixture();
    try {
      const s = f.sortie();
      const started = new Date('2026-12-14T10:00:00.000Z');
      f.jobs.begin({ id: 'stuck-job', sortieId: s, key: 'coding:nerv', hash: 'h' }, started);
      const life = lifecycle(f.dbPath);
      let until = '';
      let clock = started.getTime() + 60_000;
      const result = await executeManualUpdate(
        updateDeps(f, life, () =>
          drainForUpdate({
            open: f.open,
            now: () => new Date(clock),
            onWait: (w) => (until = w.until),
            // The job never ends: the clock passes the bound.
            sleep: async () => void (clock += CODING_JOB_TIMEOUT_MS + DRAIN_GRACE_MS),
          }),
        ),
        { revision: REV },
      );
      assert.equal(result.outcome, 'refused');
      assert.match(result.reasons.join(' '), /time limit: stuck-job/);
      assert.equal(until, new Date(started.getTime() + CODING_JOB_TIMEOUT_MS + DRAIN_GRACE_MS).toISOString());
      assert.ok(!life.order.some((o) => o.startsWith('apply')));
      assert.equal(f.jobs.receipt('stuck-job')!.state, 'running', 'running agent work is never killed');
      assert.equal(activeDrain(f.store.db), undefined);
    } finally {
      f.done();
    }
  });

  it('a cancel once the wait is over is refused: the drain is held through the stop and the update', async () => {
    const f = fixture();
    try {
      const life = lifecycle(f.dbPath);
      const cancels: boolean[] = [];
      const apply = life.applyPlan;
      life.applyPlan = async (h, p) => {
        cancels.push(clearDrain(f.store.db));
        assert.ok(activeDrain(f.store.db), 'still draining during ' + p.action);
        return apply(h, p);
      };
      const result = await executeManualUpdate(
        updateDeps(f, life, () => drainForUpdate({ open: f.open, sleep: async () => {} })),
        { revision: REV },
      );
      assert.equal(result.outcome, 'completed');
      assert.deepEqual(cancels, [false, false]);
      assert.equal(activeDrain(f.store.db), undefined);
    } finally {
      f.done();
    }
  });

  it('a release that fails keeps the update result', async () => {
    const f = fixture();
    try {
      const life = lifecycle(f.dbPath);
      const result = await executeManualUpdate(
        updateDeps(f, life, async () => ({
          ok: true,
          release: () => {
            throw new Error('database is locked');
          },
        })),
        { revision: REV },
      );
      assert.equal(result.outcome, 'completed');
    } finally {
      f.done();
    }
  });

  it('the bound is fixed when the drain starts: jobs a service without the gate keeps starting do not move it', async () => {
    const f = fixture();
    try {
      const s = f.sortie();
      const start = new Date('2026-12-14T10:00:00.000Z');
      let clock = start.getTime();
      let n = 0;
      f.jobs.begin({ id: 'job-0', sortieId: s, key: 'coding:r0', hash: 'h' }, start);
      const life = lifecycle(f.dbPath);
      const result = await executeManualUpdate(
        updateDeps(f, life, () =>
          drainForUpdate({
            open: f.open,
            now: () => new Date(clock),
            sleep: async () => {
              clock += 10 * 60_000;
              // An older service ignores the drain: a new job begins at every poll (written straight to the table).
              f.store.db
                .prepare("INSERT INTO eva_jobs(id,sortie_id,lock_key,hash,state,started) VALUES(?,?,?,?,'running',?)")
                .run(`job-${++n}`, s, `coding:r${n}`, 'h', new Date(clock).toISOString());
            },
          }),
        ),
        { revision: REV },
      );
      assert.equal(result.outcome, 'refused');
      assert.ok(clock <= start.getTime() + CODING_JOB_TIMEOUT_MS + DRAIN_GRACE_MS + 10 * 60_000, String(clock));
    } finally {
      f.done();
    }
  });

  it('another blocker refuses at once, before any wait', async () => {
    const f = fixture();
    try {
      f.jobs.begin({ id: 'running-job', sortieId: f.sortie(), key: 'coding:nerv', hash: 'h' });
      const life = lifecycle(f.dbPath);
      const plan = life.plan;
      life.plan = async (h, a) => {
        const p = await plan(h, a);
        return { ...p, blockers: [...p.blockers, 'The source checkout must be clean.'] };
      };
      let drained = false;
      const result = await executeManualUpdate(
        updateDeps(f, life, () => {
          drained = true;
          return drainForUpdate({ open: f.open, sleep: async () => {} });
        }),
        { revision: REV },
      );
      assert.equal(result.outcome, 'refused');
      assert.equal(drained, false);
      assert.match(result.reasons.join(' '), /must be clean/);
    } finally {
      f.done();
    }
  });
});

describe('F-226: what the owner sees', () => {
  it('the waiting line names the jobs and the latest time, for the terminal and the Health step', () => {
    const line = drainingLine({ jobs: ['a-1', 'b-2'], until: '2026-12-14T21:30:00.000Z' });
    assert.match(
      line,
      /^Draining for update: no new coding job starts; waiting for a-1, b-2 until \d\d:\d\d at the latest/,
    );
  });

  it('F-267-T01: the waiting line speaks Italian when NERV does', () => {
    const line = drainingLine({ jobs: ['a-1', 'b-2'], until: '2026-12-14T21:30:00.000Z' }, 'update', 'it');
    assert.match(
      line,
      /^Aspetto i job prima dell’aggiornamento: a-1, b-2, al massimo fino alle \d\d:\d\d; intanto non ne parte nessuno/,
    );
    assert.match(line, /`nerv update --cancel-drain`/);
  });

  it('nerv update takes --background and --cancel-drain, each alone', () => {
    assert.deepEqual(updateArgs(['--background']), { check: false, background: true });
    assert.deepEqual(updateArgs(['--cancel-drain']), { check: false, cancelDrain: true });
    assert.throws(() => updateArgs(['--cancel-drain', '--check']), /Usage/);
    assert.throws(() => updateArgs(['--background', '--check']), /Usage/);
  });
});
