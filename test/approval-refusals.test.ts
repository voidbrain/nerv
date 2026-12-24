import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { COORDINATOR_STATE_SCHEMA } from '../src/coordinator-snapshot.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

// B-576: what the owner reads when NERV refuses an approval for a reason it knows, through the real processes. It never
// says that nothing ran: an earlier tap, a newer approval of the same work or a restored copy may have run it.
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
      /^NERV did nothing with this answer: your approval of gmail\.send had expired\. Before you ask for it again, look at its request S-[0-9A-F]{4} and at newer ones for the same work, and check whether it is already done\.$/,
    withdrawn:
      /^NERV did nothing with this answer: your approval of gmail\.send had been withdrawn\. Before you ask for it again, look at its request S-[0-9A-F]{4} and at newer ones for the same work, and check whether it is already done\.$/,
    used: /^NERV did nothing with this answer: it had already used your approval of gmail\.send, and the action may still be running\. Its request S-[0-9A-F]{4} shows it\.$/,
    lane: /^A lane turns on only by a tap in Telegram; here it can only be rejected\.$/,
    queue: /^A queue is approved only by its Save on the page or the phone; here it can only be rejected\.$/,
    unknown:
      /^NERV did nothing with this answer: it has no card with that ID here\. Before you ask for it again, look at the cards that wait now and check whether it is already done\.$/,
    standby:
      /^NERV did nothing with this answer: this base is not the active main base now, and the card still waits\. Decide on the main base; if this is the main base, try again in a minute\.$/,
    closed:
      /^NERV did nothing with this answer: the card is already closed\. Its request S-[0-9A-F]{4} shows what happened\.$/,
  },
  it: {
    expired:
      /^NERV non ha fatto nulla con questa risposta: la tua approvazione di gmail\.send era scaduta\. Prima di chiederlo di nuovo, guarda la sua richiesta S-[0-9A-F]{4} e quelle più nuove per lo stesso lavoro, e controlla se è già stato fatto\.$/,
    withdrawn:
      /^NERV non ha fatto nulla con questa risposta: la tua approvazione di gmail\.send era stata ritirata\. Prima di chiederlo di nuovo, guarda la sua richiesta S-[0-9A-F]{4} e quelle più nuove per lo stesso lavoro, e controlla se è già stato fatto\.$/,
    used: /^NERV non ha fatto nulla con questa risposta: aveva già usato la tua approvazione di gmail\.send, e l’azione può essere ancora in corso\. La sua richiesta S-[0-9A-F]{4} la mostra\.$/,
    lane: /^Una lane si attiva solo con un tocco in Telegram; qui si può solo rifiutare\.$/,
    queue: /^Una coda si approva solo con il suo Salva sulla pagina o sul telefono; qui si può solo rifiutare\.$/,
    unknown:
      /^NERV non ha fatto nulla con questa risposta: qui non ha una card con questo ID\. Prima di chiederlo di nuovo, guarda le card che aspettano ora e controlla se è già stato fatto\.$/,
    standby:
      /^NERV non ha fatto nulla con questa risposta: questa base ora non è la base principale attiva, e la card aspetta ancora\. Decidi sulla base principale; se è questa, riprova tra un minuto\.$/,
    closed:
      /^NERV non ha fatto nulla con questa risposta: la card è già chiusa\. La sua richiesta S-[0-9A-F]{4} mostra che cosa è successo\.$/,
  },
};

describe('B-576: a refused approval says why, claims nothing it cannot know, and where to look', () => {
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
      await refused(card('queue.set', { id: 'x' }), words.queue);
      await refused(card('queue.go_on', { id: 'x' }), words.queue);
      await refused('00000000-0000-4000-8000-000000000000', words.unknown);

      // An action that ran, and then the base lost its lease: a second tap on the same card.
      const ran = card('system.status');
      assert.equal((await runtime.decide(ran, 'approve', 'dashboard')).decision, 'approve');
      // Past its time, and the sweep has not closed it yet.
      const late = mail();
      store.db.prepare('UPDATE approvals SET expires=? WHERE id=?').run('2000-01-01T00:00:00.000Z', late);
      const waiting = mail();
      store.db.exec(COORDINATOR_STATE_SCHEMA);
      store.db
        .prepare(
          "INSERT OR REPLACE INTO coordinator_state(id, coordinator_epoch, coordinator_fence, replication_mode, lease_expires_at) VALUES (1, 1, 1, 'standby', 0)",
        )
        .run();
      await refused(ran, words.closed);
      await refused(late, words.closed);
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
