import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asked, CODE, keptStore, OTHER, telegram, waitingCard } from './fixtures/kept-requests.ts';

/**
 * What a request about a picture given on the dashboard shows on Telegram: that something waits, and nothing of it.
 * The real store and channel, a stand-in for Telegram, invented data. Another request is shown whole.
 */
const CARD = 'A card waits for you on the dashboard: gmail.send.';
/** Which answer it is, why it is not here and where it is. */
const ANSWER = (id: string) =>
  `The answer to S-${id.slice(0, 4).toUpperCase()} is about a picture: read it on the dashboard.`;

test('a card of such a request is told by its tool alone, when it comes and with /cards', async (t) => {
  const { store, home } = keptStore(t);
  const b = telegram(t, store, home);
  waitingCard(store, asked(store, CODE, true), CODE);
  await b.channel.deliver();
  assert.deepEqual(b.said, [CARD]);
  await b.channel.deliver();
  assert.equal(b.said.length, 1, 'told once');
  await b.write('/cards');
  assert.deepEqual(b.said, [CARD, CARD]);
  assert.deepEqual(b.buttons, [], 'it is decided where it can be read');
  waitingCard(store, asked(store, OTHER, false), OTHER);
  await b.channel.deliver();
  assert.ok(b.said.at(-1)!.includes(OTHER) && b.buttons.length === 1, 'any other card is whole');
});

test('nor do several facts of such a request, sent as one', async (t) => {
  const { store, home } = keptStore(t);
  const b = telegram(t, store, home);
  const id = asked(store, CODE, true);
  for (const n of [1, 2])
    store.runAction(id, {
      ...{ tool: 'memory.remember', stage: 'production', alwaysAsk: true, askReason: CODE },
      args: { text: `${CODE} ${n}` },
    });
  await b.channel.deliver();
  await new Promise((done) => setTimeout(done, 3100));
  await b.channel.deliver();
  assert.deepEqual(b.said, ['A card waits for you on the dashboard: memory.remember.']);
});

test('its follow-up says where the answer is', async (t) => {
  const { store, home } = keptStore(t);
  const b = telegram(t, store, home);
  await b.channel.start(60_000);
  b.said.length = 0;
  const [one, two] = [asked(store, CODE, true), asked(store, CODE, true)];
  await b.followUp({ sortieId: one, reply: `Dice ${CODE}.` });
  await b.followUp({ sortieId: two, error: `Non trovo ${CODE}.` });
  await b.followUp({ sortieId: asked(store, OTHER, false), reply: `Dice ${OTHER}.` });
  assert.deepEqual(b.said, [ANSWER(one), ANSWER(two), `Dice ${OTHER}.`]);
  const it = telegram(t, store, home, { language: () => 'it' });
  await it.channel.start(60_000);
  await it.followUp({ sortieId: one, reply: `Dice ${CODE}.` });
  assert.equal(
    it.said.at(-1),
    `La risposta a S-${one.slice(0, 4).toUpperCase()} riguarda un'immagine: leggila sulla dashboard.`,
  );
});

test('an answer, a stop and a decision there do not repeat it', async (t) => {
  const { store, home } = keptStore(t);
  const id = asked(store, CODE, true);
  const card = waitingCard(store, id, CODE);
  Object.assign(store, { gmail: { send: async () => ({ id: CODE }) } });
  const b = telegram(t, store, home, {
    chat: async () => ({ sortieId: '', about: [id], reply: `S-1 · ${CODE}`, steps: [], waiting: [], command: true }),
    decide: async () => ({ decision: 'approve', result: { id: CODE } }),
  });
  await b.write(`/why S-${id.slice(0, 8)}`);
  await b.write('/spear');
  await b.tap(`a:${card}`);
  assert.ok(!b.said.join('\n').includes(CODE), b.said.join('\n'));
  assert.ok(b.said.includes(ANSWER(id)) && b.said.includes('Approved.'));
  assert.ok(
    b.said.some((s) => s.includes(`S-${id.slice(0, 4).toUpperCase()}`)),
    'it says which one it would stop',
  );
});

test('the main base is given no more to show on its own Telegram', async (t) => {
  const { store, home } = keptStore(t);
  const relayed: { text: string; cards: object[] }[] = [];
  const b = telegram(
    t,
    store,
    home,
    {},
    {
      quiet: async () => true,
      relay: async (text, cards) => (relayed.push({ text, cards }), true),
    },
  );
  waitingCard(store, asked(store, CODE, true), CODE);
  await b.channel.start(60_000);
  const id = asked(store, CODE, true);
  await b.followUp({ sortieId: id, reply: `Dice ${CODE}.` });
  assert.deepEqual(relayed, [
    { text: CARD, cards: [] },
    { text: ANSWER(id), cards: [] },
  ]);
});

test('a picture sent on Telegram here is answered by this bot, never through the main base, also after the night', async (t) => {
  const { store, home } = keptStore(t);
  const relayed: string[] = [];
  let night = false;
  const b = telegram(
    t,
    store,
    home,
    { quietHours: () => night },
    { quiet: async () => true, relay: async (text) => (relayed.push(text), true) },
  );
  await b.channel.start(60_000);
  b.said.length = 0;
  const there = asked(store, CODE, true, 'telegram:42');
  await b.followUp({ sortieId: there, reply: `Dice ${CODE}.` });
  assert.deepEqual(b.said, [`Dice ${CODE}.`]);
  waitingCard(store, there, CODE);
  await b.channel.deliver();
  assert.ok(b.said.at(-1)!.includes(CODE) && b.buttons.length === 1, 'its card too');
  night = true;
  await b.followUp({ sortieId: there, reply: `Di notte ${CODE}.` });
  await b.followUp({ sortieId: asked(store, OTHER, false), reply: `Dice ${OTHER}.` });
  night = false;
  (b.channel as unknown as { morningWaitMs: number }).morningWaitMs = 0;
  await b.channel.deliver();
  assert.ok(b.said.at(-1)!.includes(`Di notte ${CODE}.`), 'held for the morning, then sent from here');
  assert.ok(!relayed.join('\n').includes(CODE), relayed.join('\n'));
  await b.followUp({ sortieId: asked(store, OTHER, false), reply: `Dice ${OTHER}.` });
  assert.equal(relayed.at(-1), `Dice ${OTHER}.`, 'any other goes through the main base as before');
});

test('a picture sent on Telegram is answered there, unless the request also read one from elsewhere', async (t) => {
  const { store, home } = keptStore(t);
  const b = telegram(t, store, home);
  await b.channel.start(60_000);
  b.said.length = 0;
  const there = asked(store, CODE, true, 'telegram:42');
  await b.followUp({ sortieId: there, reply: `Dice ${CODE}.` });
  assert.deepEqual(b.said, [`Dice ${CODE}.`]);
  waitingCard(store, asked(store, CODE, true), CODE);
  store.runAction(there, { tool: 'approvals.list', args: {}, stage: 'production' });
  b.said.length = 0;
  await b.followUp({ sortieId: there, reply: `Dice ${CODE}.` });
  assert.deepEqual(b.said, [ANSWER(there), CARD]);
});

test('when the mark cannot be read nothing of a request is sent', async (t) => {
  const { store, home } = keptStore(t);
  const b = telegram(t, store, home, { keptHere: async () => Promise.reject(new Error('busy')) });
  await b.channel.start(60_000);
  const id = asked(store, OTHER, false);
  await b.followUp({ sortieId: id, reply: `Dice ${OTHER}.` });
  assert.equal(b.said.at(-1), ANSWER(id));
});
