import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { codingJobArgs } from '../src/coding-job-start.ts';
import { databasePath } from '../src/config.ts';
import { activeDrain, clearDrain, drainUpdating, EvaJobs, requestDrain } from '../src/eva-jobs.ts';
import { executeManualUpdate, type ManualUpdateDeps } from '../src/manual-update.ts';
import {
  liveDatabase,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { drainForUpdate, drainingLine, drainingStep, type DrainWait } from '../src/update-drain.ts';
import { withUpdaterSteps } from '../src/updater-status.ts';

// F-249-T05: a stand-in host and the real database, so the join between the updater and the service is the real one.
const STOP_FIRST = 'Stop the selected service and descendants first.';
const REV = 'c'.repeat(40);
const MAIL = { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' };
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function service(language: 'en' | 'it' = 'en', more: object = {}) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-gate-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language,
      timeZone: 'UTC',
      models: {},
      base: { id: 'NERV-01', name: 'NERV-01' },
      ...more,
    }),
  );
  const start = () => {
    const store = new Store(databasePath(home), undefined, { home });
    const mails: ((id: string) => void)[] = [];
    cleanups.push(async () => {
      // A mail that never answers would keep its time limit, and with it this process, for a minute.
      for (const sent of mails) sent('at the end');
      await new Promise((r) => setTimeout(r, 5));
      store.close();
    });
    const gmail = {
      send: () => new Promise((done) => mails.push((id) => done({ id }))),
      search: async () => ({ tainted: true, query: 'invoice', messages: [] }),
    };
    Object.assign(store, { gmail });
    return { store, mails };
  };
  const { store, mails } = start();
  const card = () => {
    const sortie = store.ledger.openSortie('owner', 'Send the invoice mail', 'trusted');
    return store.runAction(sortie, { tool: 'gmail.send', stage: 'production', args: MAIL }).approvalId!;
  };
  const approve = (id: string) => store.decide(id, 'approve', 'owner');
  const waits = (id: string) => store.ledger.pendingApprovals().some((a) => a.id === id);
  return { home, store, mails, start, card, approve, waits, open: () => liveDatabase(databasePath(home), false) };
}

/** Runs the updater; `sleep` is what happens in the service while it waits, `onStop` right before the stop. */
async function update(
  s: ReturnType<typeof service>,
  o: {
    sleep?: (n: number) => unknown;
    onStop?: () => unknown;
    onUpdate?: () => unknown;
    now?: () => Date;
    language?: 'en' | 'it';
    /** The service is seen stopped from this poll on. */
    stoppedAt?: number;
    agents?: () => Promise<string[]>;
  } = {},
) {
  const applied: string[] = [];
  const waited: DrainWait[] = [];
  let polls = 0;
  const down = () => applied.includes('stop') || polls >= (o.stoppedAt ?? Infinity);
  const deps: ManualUpdateDeps = {
    resolveUpdate: async () => ({ status: 'update-available', availableRevision: REV }) as never,
    lifecycleHost: () =>
      ({
        context: {},
        inspect: async () => ({ registration: down() ? 'absent' : 'owned', runtime: down() ? 'stopped' : 'owned' }),
      }) as unknown as ServiceHost,
    stopFirst: true,
    plan: async (_h, action) =>
      ({
        action,
        blockers: action === 'update' && !down() ? [STOP_FIRST] : [],
        digest: 'd'.repeat(64),
      }) as unknown as ServicePlan,
    applyPlan: async (_h, p, _confirm, _onStep, beforeStop) => {
      if (p.action === 'stop') {
        await o.onStop?.();
        const held = beforeStop?.() ?? [];
        if (held.length) return { state: 'refused', digest: p.digest, recovery: held } as unknown as ServiceReceipt;
      } else await o.onUpdate?.();
      applied.push(p.action);
      return { state: 'completed', digest: p.digest } as unknown as ServiceReceipt;
    },
    readReceipt: () => ({ state: 'absent' as const }),
    ...(o.language ? { language: o.language } : {}),
    drain: (stopped) =>
      drainForUpdate({
        open: s.open,
        stopped,
        ...(o.agents ? { agents: o.agents } : {}),
        ...(o.language ? { language: o.language } : {}),
        onWait: (w) => waited.push(w),
        ...(o.now ? { now: o.now } : {}),
        sleep: async () => {
          if (++polls > 20) throw new Error('The updater waits too long.');
          await o.sleep?.(polls);
        },
      }),
  };
  return { ...(await executeManualUpdate(deps, { revision: REV })), applied, polls, waited };
}

describe('F-174-T51: an agent that begins while the running actions are waited for', () => {
  /** An action runs; at the second look at the agents, which comes after it ended, `then` is the answer. */
  const run = async (then: string[]) => {
    const s = service();
    s.approve(s.card());
    let asked = 0;
    const result = await update(s, {
      agents: async () => (asked++ ? then : []),
      sleep: async () => {
        s.mails.shift()?.('sent');
        await new Promise((done) => setTimeout(done, 5));
      },
    });
    return { s, asked, result };
  };
  it('is asked about before the stop: a no stops nothing and lets actions start again', async () => {
    const { s, asked, result } = await run(['Named.', 'Close them.']);
    assert.equal(asked, 2);
    assert.equal(result.outcome, 'refused');
    assert.deepEqual(result.reasons, ['Named.']);
    assert.ok(result.recovery.includes('Close them.'));
    assert.deepEqual(result.applied, []);
    assert.equal(activeDrain(s.store.db), undefined, 'the drain is let go');
  });
  it('a yes, or no agent, lets the update go on', async () => {
    const { asked, result } = await run([]);
    assert.equal(asked, 2);
    assert.deepEqual(result.applied, ['stop', 'update']);
  });
});

describe('F-249-T05: no action starts once the updater has decided', () => {
  for (const [language, words] of [
    ['en', /^NERV is about to stop for an update: nothing was done or sent\. Try again in a few minutes\.$/],
    [
      'it',
      /^NERV sta per fermarsi per un aggiornamento: non ha fatto né inviato nulla\. Riprova tra qualche minuto\.$/,
    ],
  ] as const)
    it(`an approval right before the stop decides nothing and says so (${language}); after the update it works`, async () => {
      const s = service(language);
      const id = s.card();
      const result = await update(s, {
        onStop: () => {
          assert.throws(() => s.approve(id), { message: words });
          assert.equal(s.waits(id), true, 'the card still waits');
          // Not only cards: what the gate lets through by itself does not start either.
          const sortie = s.store.ledger.openSortie('misato', 'Find the invoice', 'trusted');
          const search = { tool: 'gmail.search', stage: 'production' as const, args: { query: 'invoice' } };
          assert.throws(() => s.store.runAction(sortie, search), { message: words });
        },
      });
      assert.equal(result.outcome, 'completed', JSON.stringify(result));
      assert.equal(s.mails.length, 0);
      s.approve(id);
      assert.equal(s.mails.length, 1);
    });

  it('waits for an action approved after the check, and for one approved but not started', async () => {
    const s = service();
    const [mail, outside, late] = [s.card(), s.card(), s.card()];
    const running = s.approve(mail).pending!;
    // An outside tool: the approval is recorded first, the resumed request makes the call.
    const { grantId } = s.store.ledger.decide(outside, 'approve', 'owner');
    const result = await update(s, {
      sleep: async (n) => {
        assert.throws(() => s.approve(late), /about to stop/);
        if (n === 1) {
          s.mails[0]!('sent-1');
          await running;
        } else if (n === 2) s.store.ledger.authorize(grantId!, 'gmail.send', MAIL);
        else {
          const a = s.store.db.prepare(
            'SELECT x.id,x.sortie_id FROM actions x JOIN grants g ON g.action_id=x.id WHERE g.id=?',
          );
          const { id, sortie_id } = a.get(grantId!) as { id: string; sortie_id: string };
          s.store.ledger.finished(sortie_id, id, 'gmail.send', { result: 'sent' });
        }
      },
    });
    assert.deepEqual([result.outcome, result.polls], ['completed', 3], JSON.stringify(result));
  });

  it('gives up when an action does not end: nothing is stopped, and the service starts actions again', async () => {
    const s = service();
    const [mail, late] = [s.card(), s.card()];
    void s.approve(mail);
    let clock = Date.now();
    const result = await update(s, { now: () => new Date(clock), sleep: () => (clock += 4 * 60_000) });
    assert.deepEqual([result.outcome, result.applied], ['refused', []]);
    assert.match(
      result.reasons.join(' '),
      /^gmail\.send has not ended yet\. It can hold the update back until \d\d:\d\d\.$/,
    );
    assert.match(result.recovery.join(' '), /Nothing was stopped; NERV keeps running/);
    assert.ok(result.waited.length);
    for (const language of ['en', 'it'] as const)
      for (const text of [
        drainingLine(result.waited[0]!, 'update', language),
        ...Object.values(drainingStep(result.waited[0]!, language)),
      ]) {
        assert.doesNotMatch(text, /job|cancel-drain/, text);
      }
    assert.equal(activeDrain(s.store.db), undefined);
    s.approve(late);
    assert.equal(s.mails.length, 2);
  });

  it('does not stop NERV while an action without a known outcome may still run', async () => {
    const s = service();
    s.store.executorTimeoutMs = 20;
    await s.approve(s.card()).pending;
    const result = await update(s);
    assert.deepEqual([result.outcome, result.applied, result.polls], ['refused', [], 0]);
    assert.match(result.reasons.join(' '), /does not know whether gmail\.send has ended.* until \d\d:\d\d\.$/);
    const it = await update(s, { language: 'it' });
    assert.match(it.reasons.join(' '), /^NERV non sa se gmail\.send è finito.* fino alle \d\d:\d\d\.$/);
    assert.match(it.recovery.join(' '), /nerv update.*Non ho fermato nulla/);
    const later = new Date(Date.now() + 61 * 60_000);
    assert.equal((await update(s, { now: () => later })).outcome, 'completed');
  });

  it('an updater that died holds nothing back', () => {
    const s = service();
    const gone = Number(spawnSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).stdout);
    requestDrain(s.store.db, 'update');
    assert.equal(drainUpdating(s.store.db), 'updating');
    const id = s.card();
    assert.throws(() => s.approve(id), /about to stop/);
    s.store.db.prepare('UPDATE eva_drain SET owner=?').run(gone);
    s.approve(id);
    assert.equal(s.mails.length, 1);
  });

  it('a gate that nobody opens again does not stay closed for ever, whatever its process id says', () => {
    const s = service();
    const id = s.card();
    requestDrain(s.store.db, 'update');
    drainUpdating(s.store.db, process.pid, new Date(Date.now() - 14 * 60_000));
    assert.throws(() => s.approve(id), /about to stop/);
    drainUpdating(s.store.db, process.pid, new Date(Date.now() - 16 * 60_000));
    s.approve(id);
    assert.equal(s.mails.length, 1);
  });

  it('any process of NERV is held back until the stop is done; the updated service starts actions at once', async () => {
    const s = service();
    const id = s.card();
    const result = await update(s, {
      // Another nerv command, opened after the gate closed.
      onStop: () => assert.throws(() => s.start().store.decide(id, 'approve', 'owner'), /about to stop/),
      // The service the update starts, while the updater still checks it.
      onUpdate: () => {
        const next = s.start();
        next.store.decide(id, 'approve', 'owner');
        assert.equal(next.mails.length, 1);
      },
    });
    assert.equal(result.outcome, 'completed', JSON.stringify(result));
  });

  it('does not wait for an action of a service that is stopped', async () => {
    const s = service();
    void s.approve(s.card());
    assert.deepEqual([(await update(s, { stoppedAt: 0 })).outcome], ['completed']);
    const later = await update(s, { stoppedAt: 2 });
    assert.deepEqual([later.outcome, later.polls], ['completed', 2]);
  });

  it('the suggested words of a fact are not taken over by an approval that was refused', () => {
    const s = service();
    const sortie = s.store.ledger.openSortie('owner', 'Remember it', 'trusted');
    const args = { text: 'Cofee at 8', suggestedText: 'Coffee at 8' };
    const id = s.store.runAction(sortie, { tool: 'memory.remember', stage: 'production', args }).approvalId!;
    requestDrain(s.store.db, 'update');
    drainUpdating(s.store.db);
    assert.throws(() => s.store.decide(id, 'approve', 'owner', { useSuggestedFix: true }), /about to stop/);
    clearDrain(s.store.db, process.pid);
    s.approve(id);
    assert.equal(s.store.memory.list()[0]!.text, 'Cofee at 8');
  });

  it('after a sleep the gate is closed again before the updater trusts it', async (t) => {
    const s = service();
    const [mail, late] = [s.card(), s.card()];
    const first = s.approve(mail).pending!;
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const result = await update(s, {
      sleep: async () => {
        t.mock.timers.tick(20 * 60_000);
        s.mails[0]!('sent-1');
        await first;
      },
      onStop: () => assert.throws(() => s.approve(late), /about to stop/),
    });
    assert.equal(result.outcome, 'completed', JSON.stringify(result));
  });

  it('looks once more right before the stop: an action that started after a sleep there is not cut off', async (t) => {
    for (const language of ['en', 'it'] as const) {
      const s = service(language);
      const [mail, late] = [s.card(), s.card()];
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const result = await update(s, {
        language,
        onStop: () => {
          t.mock.timers.tick(20 * 60_000);
          s.approve(mail);
        },
      });
      t.mock.timers.reset();
      assert.deepEqual([result.outcome, result.applied], ['refused', []], JSON.stringify(result));
      assert.match(
        result.reasons.join(' '),
        language === 'it' ? /^gmail\.send non è ancora finito/ : /^gmail\.send has not ended yet/,
      );
      assert.match(result.recovery.join(' '), language === 'it' ? /Non ho fermato nulla/ : /not stopped/);
      s.approve(late);
      assert.equal(s.mails.length, 2, 'the service works as before');
    }
  });

  for (const [language, job, ended, unread] of [
    [
      'en',
      /^Coding-agent \(EVA\) jobs are running: late-job\./,
      /^The drain ended before the stop\.$/,
      /^NERV could not check what is still running, so it did not stop\. \(disk I\/O error\)$/,
    ],
    [
      'it',
      /^Ci sono job di coding \(EVA\) in corso: late-job\./,
      /^L’attesa per l’aggiornamento è finita prima dell’arresto\.$/,
      /^NERV non ha potuto controllare che cosa è ancora in corso, quindi non si è fermato\. \(disk I\/O error\)$/,
    ],
  ] as const)
    it(`the very last look refuses, and says why (${language})`, async () => {
      const s = service(language);
      const jobs = new EvaJobs(s.store.db);
      jobs.begin({ id: 'late-job', sortieId: 's', key: 'coding:nerv', hash: 'h' });
      jobs.finish('late-job', 'completed');
      const refused = async (onStop: () => unknown, words: RegExp, open = s.open) => {
        const result = await update({ ...s, open }, { language, onStop });
        assert.deepEqual([result.outcome, result.applied], ['refused', []], JSON.stringify(result));
        assert.match(result.reasons.join(' '), words);
        assert.equal(activeDrain(s.store.db), undefined, 'the drain is over');
      };
      await refused(() => s.store.db.exec("UPDATE eva_jobs SET state='running'"), job);
      s.store.db.exec("UPDATE eva_jobs SET state='completed'");
      await refused(() => clearDrain(s.store.db, process.pid), ended);
      let broken = 0;
      const open = () => {
        if (broken && !--broken) throw new Error('disk I/O error');
        return s.open();
      };
      await refused(() => (broken = 1), unread, open);
      // The same while it still waits for an action.
      const running = s.approve(s.card()).pending;
      const waiting = await update({ ...s, open }, { language, sleep: () => (broken = 1) });
      assert.deepEqual([waiting.outcome, waiting.applied], ['refused', []], JSON.stringify(waiting));
      assert.match(waiting.reasons.join(' '), unread);
      assert.match(waiting.recovery.join(' '), language === 'it' ? /Non ho fermato nulla/ : /Nothing was stopped/);
      s.mails[0]!('sent-1');
      await running;
    });

  it('waits for a pause that is on its way to the printer of another base', async () => {
    const s = service('en', { prints: { slicer: 'NERV-02' } });
    let pause: Awaited<ReturnType<Store['pausePrinter']>> | undefined;
    const paused = async () => (pause = await s.store.pausePrinter({ words: 'pause the print', conversation: 'cli' }));
    await paused();
    const result = await update(s, {
      sleep: () => s.store.ledger.finished(pause!.sortieId, pause!.actionId, 'printer.pause', { result: 'paused' }),
    });
    assert.deepEqual([result.outcome, result.polls], ['completed', 1], JSON.stringify(result));
    // One that starts after the updater's wait is seen by the last look.
    const again = await update(s, { onStop: paused });
    assert.deepEqual([again.outcome, again.applied], ['refused', []], JSON.stringify(again));
  });

  it("the updater's steps pass the last look on to the stop", async () => {
    const s = service();
    const seen: unknown[] = [];
    const look = () => [];
    const deps = withUpdaterSteps(s.home, {
      resolveUpdate: async () => ({}) as never,
      applyPlan: async (...args) => {
        seen.push(args[4]);
        return { state: 'completed' } as unknown as ServiceReceipt;
      },
    });
    await deps.applyPlan!({} as ServiceHost, { action: 'stop' } as ServicePlan, 'd', undefined, look);
    assert.deepEqual(seen, [look]);
  });

  it('approving again after the grant expired is still written in the log', () => {
    const s = service();
    const id = s.card();
    s.store.ledger.decide(id, 'approve', 'owner');
    s.store.db.prepare('UPDATE grants SET expires=?').run('2000-01-01T00:00:00.000Z');
    assert.throws(() => s.approve(id), /expired/);
    assert.equal(s.store.db.prepare("SELECT count(*) AS n FROM events WHERE kind='grant.denied'").get()!.n, 1);
  });

  for (const [language, words] of [
    ['en', /^NERV is draining for an update since \d\d:\d\d: .*The card stays pending: approve it once it is done\.$/],
    [
      'it',
      /^NERV si sta svuotando per un aggiornamento dalle \d\d:\d\d: .*La card resta in attesa: approvala quando ha finito\.$/,
    ],
  ] as const)
    it(`through the real processes: a coding job's card says why it waits while the update waits for jobs (${language})`, async () => {
      const s = service(language);
      const sortie = s.store.ledger.openSortie('owner', 'Start a job', 'trusted');
      const args = codingJobArgs({ repoId: 'nerv', stepId: 'F-153-T06', agent: 'claude' });
      const id = s.store.runAction(sortie, { tool: 'coding.start_job', stage: 'production', args }).approvalId!;
      const runtime = new Runtime(databasePath(s.home), undefined, s.home);
      cleanups.push(() => runtime.close());
      await runtime.ready();
      requestDrain(s.store.db, 'update');
      await assert.rejects(runtime.decide(id, 'approve', 'dashboard'), { message: words });
      assert.equal(s.waits(id), true);
      drainUpdating(s.store.db);
      await assert.rejects(runtime.decide(id, 'approve', 'dashboard'), { message: /about to stop|sta per fermarsi/ });
      assert.equal(s.waits(id), true);
    });

  it('through the real processes: the owner reads why, no card and no open run is left, and a pause goes through', async () => {
    const s = service('it');
    const id = s.card();
    const runtime = new Runtime(databasePath(s.home), undefined, s.home);
    cleanups.push(() => runtime.close());
    await runtime.ready();
    requestDrain(s.store.db, 'update');
    drainUpdating(s.store.db);
    const words = /^NERV sta per fermarsi per un aggiornamento: non ha fatto né inviato nulla\./;
    const open = () => s.store.sorties(50).filter((r) => r.closed === null).length;
    await assert.rejects(runtime.decide(id, 'approve', 'dashboard'), { message: words });
    assert.deepEqual([s.waits(id), open()], [true, 1]);
    const read = { request: 'Che tempo fa', tool: 'weather.forecast', args: {} };
    await assert.rejects(runtime.act(read), { message: words });
    // This base has no printer: the pause is tried, so the answer is about the printer and not about the update.
    const pause = await runtime.chat('metti in pausa la stampa');
    assert.doesNotMatch(pause.reply!, /non so se|aggiornamento/);
    assert.deepEqual([s.store.approvals(20).map((a) => a.id), open()], [[id], 1]);
  });
});
