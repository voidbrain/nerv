import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { activeDrain, drainUpdating, requestDrain } from '../src/eva-jobs.ts';
import { executeManualUpdate, type ManualUpdateDeps } from '../src/manual-update.ts';
import {
  liveDatabase,
  type ServiceHost,
  type ServicePlan,
  type ServiceReceipt,
} from '../src/node-lifecycle-execution.ts';
import { Store } from '../src/store.ts';
import { drainForUpdate } from '../src/update-drain.ts';

// F-249-T05: a stand-in host and the real database, so the join between the updater and the service is the real one.
const STOP_FIRST = 'Stop the selected service and descendants first.';
const REV = 'c'.repeat(40);
const MAIL = { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' };
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0).reverse()) c();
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
    cleanups.push(() => store.close());
    const mails: ((id: string) => void)[] = [];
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
  o: { sleep?: (n: number) => unknown; onStop?: () => unknown; now?: () => Date } = {},
) {
  const applied: string[] = [];
  let polls = 0;
  const deps: ManualUpdateDeps = {
    resolveUpdate: async () => ({ status: 'update-available', availableRevision: REV }) as never,
    lifecycleHost: () =>
      ({ context: {}, inspect: async () => ({ registration: 'owned', runtime: 'owned' }) }) as unknown as ServiceHost,
    stopFirst: true,
    plan: async (_h, action) =>
      ({
        action,
        blockers: action === 'update' && !applied.includes('stop') ? [STOP_FIRST] : [],
        digest: 'd'.repeat(64),
      }) as unknown as ServicePlan,
    applyPlan: async (_h, p) => {
      if (p.action === 'stop') await o.onStop?.();
      applied.push(p.action);
      return { state: 'completed', digest: p.digest } as unknown as ServiceReceipt;
    },
    readReceipt: () => ({ state: 'absent' as const }),
    drain: () =>
      drainForUpdate({
        open: s.open,
        ...(o.now ? { now: o.now } : {}),
        sleep: async () => {
          if (++polls > 20) throw new Error('The updater waits too long.');
          await o.sleep?.(polls);
        },
      }),
  };
  return { ...(await executeManualUpdate(deps, { revision: REV })), applied, polls };
}

describe('F-249-T05: no action starts once the updater has decided', () => {
  for (const [language, words] of [
    ['en', /^NERV is about to stop for an update, so it did nothing\. Try again in a few minutes\.$/],
    ['it', /^NERV sta per fermarsi per un aggiornamento, quindi non ha fatto nulla\. Riprova tra qualche minuto\.$/],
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
    assert.match(result.reasons.join(' '), /still runs: gmail\.send/);
    assert.match(result.recovery.join(' '), /Nothing was stopped/);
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
    assert.match(result.reasons.join(' '), /does not know whether gmail\.send has ended/);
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

  it('the updated service starts actions at once, while the updater still checks it', async () => {
    const s = service();
    const id = s.card();
    requestDrain(s.store.db, 'update');
    drainUpdating(s.store.db);
    await new Promise((r) => setTimeout(r, 5));
    const next = s.start();
    next.store.decide(id, 'approve', 'owner');
    assert.equal(next.mails.length, 1);
  });
});
