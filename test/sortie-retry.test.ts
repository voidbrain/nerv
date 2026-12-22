import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { OWNER_SOURCE, Store } from '../src/store.ts';

// F-257-T01: a sortie that ended action.failed can be re-sent by id, once more per call, never twice at once.
// Invented addresses and messages only; no network.

function withStore(work: (store: Store) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-sortie-retry-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  return work(store).finally(() => {
    store.close();
    rmSync(home, { recursive: true, force: true });
  });
}

const ARGS = { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' };

/** Sends a mail that the executor refuses with `error`, so the sortie ends action.failed. */
async function failedSortie(store: Store, error: string): Promise<string> {
  Object.assign(store, { gmail: { send: () => Promise.reject(new Error(error)) } });
  const sortie = store.ledger.openSortie(OWNER_SOURCE, 'send the invoice mail', 'trusted');
  const card = store.runAction(sortie, { tool: 'gmail.send', stage: 'production', args: ARGS });
  const decided = store.decide(card.approvalId!, 'approve', 'owner') as { pending?: Promise<unknown> };
  await decided.pending;
  assert.ok(store.events(sortie).some((e) => e.kind === 'action.failed'));
  return sortie;
}

const retried = (store: Store, sortieId: string) =>
  store.events(sortieId).find((e) => e.kind === 'sortie.retried')?.payload as
    { of: string; attempt: number; repeat: boolean } | undefined;

describe('F-257-T01: re-send a failed sortie by id', () => {
  it('re-sends the original tool and message as a new attempt linked to the first', async () => {
    await withStore(async (store) => {
      const first = await failedSortie(store, 'SMTP refused the message.');
      const retry = store.retrySortie(first)!;
      assert.notEqual(retry.sortieId, first);
      assert.equal(retry.attempt, 2);
      assert.equal(retry.repeat, false);
      assert.ok(retry.approvalId, 'the same gate applies: gmail.send waits for the owner again');
      const action = store.db.prepare('SELECT tool,args FROM actions WHERE sortie_id=?').get(retry.sortieId) as {
        tool: string;
        args: string;
      };
      assert.equal(action.tool, 'gmail.send');
      assert.deepEqual(JSON.parse(action.args), ARGS);
      assert.deepEqual(retried(store, retry.sortieId), { of: first, attempt: 2, repeat: false });
    });
  });

  it('refuses a second re-send of the same failed sortie', async () => {
    await withStore(async (store) => {
      const first = await failedSortie(store, 'SMTP refused the message.');
      store.retrySortie(first);
      assert.throws(() => store.retrySortie(first), /already re-sent/);
    });
  });

  it('counts attempts along the chain', async () => {
    await withStore(async (store) => {
      const first = await failedSortie(store, 'SMTP refused the message.');
      const second = store.retrySortie(first)!;
      const decided = store.decide(second.approvalId!, 'approve', 'owner') as { pending?: Promise<unknown> };
      await decided.pending;
      const third = store.retrySortie(second.sortieId)!;
      assert.equal(third.attempt, 3);
      assert.equal(retried(store, third.sortieId)?.of, second.sortieId);
    });
  });

  it('refuses a sortie that is not in a failed end state, and says nothing for an unknown id', async () => {
    await withStore(async (store) => {
      Object.assign(store, { gmail: { send: () => Promise.resolve({ id: 'sent-1' }) } });
      const open = store.ledger.openSortie(OWNER_SOURCE, 'still running', 'trusted');
      assert.throws(() => store.retrySortie(open), /not failed/);
      const card = store.runAction(open, { tool: 'gmail.send', stage: 'production', args: ARGS });
      const decided = store.decide(card.approvalId!, 'approve', 'owner') as { pending?: Promise<unknown> };
      await decided.pending;
      assert.throws(() => store.retrySortie(open), /not failed/);
      assert.equal(store.retrySortie('00000000-0000-4000-8000-000000000000'), null);
      assert.equal(store.db.prepare('SELECT count(*) AS n FROM sorties').get()!.n, 1, 'no sortie was opened');
    });
  });

  it('marks the retry a repeat when the first attempt may have taken effect', async () => {
    await withStore(async (store) => {
      const first = await failedSortie(
        store,
        'The executor did not answer in time: outcome unknown — it may still finish; check before retrying.',
      );
      const retry = store.retrySortie(first)!;
      assert.equal(retry.repeat, true);
      assert.equal(retried(store, retry.sortieId)?.repeat, true);
    });
  });
});
