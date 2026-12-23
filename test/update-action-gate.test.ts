import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { activeDrain, clearDrain, drainUpdating, requestDrain } from '../src/eva-jobs.ts';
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

// F-249-T05: a stand-in host and the real database, so the join between the updater and the service is the real one.
const STOP_FIRST = 'Stop the selected service and descendants first.';
const REV = 'c'.repeat(40);
const MAIL = { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' };
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function service(language: 'en' | 'it' = 'en') {
  const home = mkdtempSync(join(tmpdir(), 'nerv-gate-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ port: 4317, language, timeZone: 'UTC', models: {}, base: { id: 'NERV-01', name: 'NERV-01' } }),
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
    applyPlan: async (_h, p) => {
      if (p.action === 'stop') await o.onStop?.();
      else await o.onUpdate?.();
      applied.push(p.action);
      return { state: 'completed', digest: p.digest } as unknown as ServiceReceipt;
    },
    readReceipt: () => ({ state: 'absent' as const }),
    ...(o.language ? { language: o.language } : {}),
    drain: (stopped) =>
      drainForUpdate({
        open: s.open,
        stopped,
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
