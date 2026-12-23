import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { COORDINATOR_STATE_SCHEMA } from '../src/coordinator-snapshot.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

// B-576: what the owner reads when NERV refuses an approval for a reason it knows, through the real processes.
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function service(language: 'en' | 'it') {
  const home = mkdtempSync(join(tmpdir(), 'nerv-refusals-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({ port: 4317, language, timeZone: 'UTC', models: {}, base: { id: 'NERV-01', name: 'NERV-01' } }),
  );
  const store = new Store(databasePath(home), undefined, { home });
  cleanups.push(() => store.close());
  const card = (tool: string, args: Record<string, unknown> = {}) => {
    const sortie = store.ledger.openSortie('owner', 'A neutral request', 'trusted');
    return store.ledger.propose(sortie, { tool, args, stage: 'production' }).approvalId!;
  };
  const mail = () => card('gmail.send', { to: 'someone@example.test', subject: 'Invoice', body: 'Neutral.' });
  return { home, store, card, mail };
}

const WORDS = {
  en: {
    expired:
      /^Nothing ran: your approval of gmail\.send had expired before NERV could use it\. If you still want it, ask for it again\.$/,
    withdrawn:
      /^Nothing ran: your approval of gmail\.send was withdrawn before NERV could use it\. If you still want it, ask for it again\.$/,
    used: /^NERV had already used your approval of gmail\.send, so it did not start it again\. Its request shows how it ended\.$/,
    lane: /^A lane turns on only by a tap in Telegram; here it can only be rejected\.$/,
    queue: /^A queue card is approved only by a tap in Telegram; here it can only be rejected\.$/,
    unknown:
      /^NERV has no card with that ID here, so nothing was decided and nothing ran\. Look at the cards that wait now\.$/,
    standby:
      /^This base is not the active main base now, so nothing was decided and nothing ran\. Decide on the main base; if this is the main base, try again in a minute\. \(.+\)$/,
  },
  it: {
    expired:
      /^Non è partito nulla: la tua approvazione di gmail\.send era scaduta prima che NERV potesse usarla\. Se lo vuoi ancora, chiedilo di nuovo\.$/,
    withdrawn:
      /^Non è partito nulla: la tua approvazione di gmail\.send è stata ritirata prima che NERV potesse usarla\. Se lo vuoi ancora, chiedilo di nuovo\.$/,
    used: /^NERV aveva già usato la tua approvazione di gmail\.send, quindi non lo ha fatto partire di nuovo\. La sua richiesta mostra com’è finita\.$/,
    lane: /^Una lane si attiva solo con un tocco in Telegram; qui si può solo rifiutare\.$/,
    queue: /^Una card di una coda si approva solo con un tocco in Telegram; qui si può solo rifiutare\.$/,
    unknown:
      /^NERV non ha qui una card con questo ID, quindi non ha deciso nulla e non è partito nulla\. Guarda le card che aspettano ora\.$/,
    standby:
      /^Questa base ora non è la base principale attiva, quindi non ha deciso nulla e non è partito nulla\. Decidi sulla base principale; se è questa, riprova tra un minuto\. \(.+\)$/,
  },
};

describe('B-576: a refused approval says why nothing ran and what to do', () => {
  for (const language of ['en', 'it'] as const) {
    const words = WORDS[language];
    it(`through the real processes (${language})`, async () => {
      const { home, store, card, mail } = service(language);
      const runtime = new Runtime(databasePath(home), undefined, home);
      cleanups.push(() => runtime.close());
      await runtime.ready();
      const refused = (id: string, message: RegExp) =>
        assert.rejects(runtime.decide(id, 'approve', 'dashboard'), { message });

      const expired = mail();
      store.ledger.decide(expired, 'approve', 'owner');
      store.db.prepare('UPDATE grants SET expires=?').run('2000-01-01T00:00:00.000Z');
      await refused(expired, words.expired);
      assert.equal(store.db.prepare("SELECT count(*) AS n FROM events WHERE kind='grant.denied'").get()!.n, 1);

      const withdrawn = mail();
      store.ledger.decide(withdrawn, 'approve', 'owner');
      store.db.prepare('UPDATE grants SET revoked=? WHERE revoked IS NULL').run(new Date().toISOString());
      await refused(withdrawn, words.withdrawn);
      assert.equal(store.db.prepare('SELECT count(*) AS n FROM grants WHERE used IS NOT NULL').get()!.n, 0);

      await refused(card('lane.approve', { laneId: 'x' }), words.lane);
      await refused(card('queue.allow', { id: 'x' }), words.queue);
      await refused('00000000-0000-4000-8000-000000000000', words.unknown);

      const waiting = mail();
      store.db.exec(COORDINATOR_STATE_SCHEMA);
      store.db
        .prepare(
          "INSERT OR REPLACE INTO coordinator_state(id, coordinator_epoch, coordinator_fence, replication_mode, lease_expires_at) VALUES (1, 1, 1, 'standby', 0)",
        )
        .run();
      await refused(waiting, words.standby);
      assert.ok(store.ledger.pendingApprovals().some((a) => a.id === waiting));
    });

    it(`another process of NERV used the approval first (${language})`, () => {
      const { store, mail } = service(language);
      const id = mail();
      const { grantId } = store.ledger.decide(id, 'approve', 'owner');
      const seen = store.ledger.grantAction(grantId!)!;
      store.ledger.authorize(grantId!, seen.tool, seen.args);
      store.ledger.grantAction = () => seen;
      assert.throws(() => store.decide(id, 'approve', 'dashboard'), { message: words.used });
    });
  }

  it('an unexpected error stays hidden', async () => {
    const { home, store, mail } = service('en');
    const runtime = new Runtime(databasePath(home), undefined, home);
    cleanups.push(() => runtime.close());
    await runtime.ready();
    const id = mail();
    store.db.exec("CREATE TRIGGER broken BEFORE INSERT ON grants BEGIN SELECT RAISE(ABORT, 'private detail'); END");
    await assert.rejects(runtime.decide(id, 'approve', 'dashboard'), { message: 'Internal error.' });
  });
});
