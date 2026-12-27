import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  approvalMessage,
  askWords,
  expiryLine,
  messageRow,
  messageWhen,
  reminderIn,
  reminderWhen,
  stateLine,
} from '../src/home-view.ts';
import type { ApprovalRow } from '../src/dashboard-view.ts';
import { builtinTools } from '../src/executors.ts';
import { ballot, defaultPolicy } from '../src/policy.ts';

const NOW = new Date('2030-12-23T08:41:00Z');
const ZONE = 'Europe/Rome';
const row = (over: Partial<ApprovalRow>): ApprovalRow => ({
  id: 'a1',
  sortie: 'S-1',
  sortieId: 's1',
  tool: 'docs.save',
  args: { title: 'Neutral', body: 'x'.repeat(900) },
  effect: 'reversible',
  pattern: 'blue',
  reason: 'New document.',
  expires: 0,
  sync: null,
  verdicts: [],
  ...over,
});

test('F-130-T33: the state line says it in words, with the reason when something needs a look', () => {
  assert.deepEqual(stateLine('ok', [], 'en'), {
    mark: '✓',
    title: 'All well',
    detail: 'Nothing is broken or stuck.',
    tone: 'ok',
  });
  assert.equal(stateLine('ok', [], 'it').title, 'Tutto bene');
  const look = stateLine('degraded', ['one', 'two'], 'en');
  assert.deepEqual([look.title, look.detail, look.tone], ['Needs a look', 'one · two', 'warn']);
  assert.equal(stateLine('issue', [], 'en').tone, 'danger');
  assert.equal(stateLine('unknown', [], 'en').title, 'Checking');
});

test('F-130-T33: every tool that can ask for a yes has a plain name, in English and Italian', () => {
  for (const { name: tool, effect } of builtinTools) {
    if (effect === 'read') continue;
    const [en, it] = (['en', 'it'] as const).map((language) => askWords(row({ tool }), language).title);
    const missing = `${tool}: add its plain name, in English and Italian, to ASKS in src/home-view.ts`;
    for (const title of [en!, it!]) assert.doesNotMatch(title, /[._]/, missing);
    assert.notEqual(en, it, missing);
  }
});

test('F-130-T33: a name says what the tool does, no more and no less', () => {
  const names = (tool: string) => (['en', 'it'] as const).map((language) => askWords(row({ tool }), language).title);
  assert.deepEqual(names('settings.schedule'), [
    'Change when the daily brief and the nightly memory run start',
    'Cambia l’ora del riepilogo quotidiano e del riordino notturno dei ricordi',
  ]);
  assert.deepEqual(names('fleet.chat'), [
    'Update the drones, their parts or the spares',
    'Aggiorna i droni, i loro pezzi o i ricambi',
  ]);
  assert.deepEqual(names('desktop.record'), ['Record the mouse on the computer', 'Registra il mouse sul computer']);
});

test('F-130-T33: an approval reads in plain words and shows every argument whole', () => {
  const save = askWords(row({}), 'en');
  assert.equal(save.title, 'Save a document');
  assert.deepEqual(save.fields, [
    { name: 'Title', value: 'Neutral' },
    { name: 'Text', value: 'x'.repeat(900) },
  ]);
  assert.equal(askWords(row({}), 'it').title, 'Salva un documento');
  assert.deepEqual(askWords(row({ tool: 'memory.remember', args: { text: 'Tea at five' } }), 'en').fields, [
    { name: '', value: 'Tea at five' },
  ]);
  assert.equal(askWords(row({ tool: 'hub.water', args: { ml: 5, bed: { id: 1 } } }), 'en').title, 'hub.water');
  assert.deepEqual(askWords(row({ tool: 'hub.water', args: { ml: 5, bed: { id: 1 } } }), 'en').fields, [
    { name: 'ml', value: '5' },
    { name: 'bed', value: '{"id":1}' },
  ]);
  const due = (at: string) =>
    askWords(row({ tool: 'reminders.add', args: { title: 'Tea', due: at } }), 'en', ZONE).fields[1];
  assert.deepEqual(due('2030-12-24T08:00:00Z'), { name: 'When', value: 'Tuesday, 24 December 2030 at 09:00' });
  assert.deepEqual(due('2030-12-24T08:00:07Z'), { name: 'When', value: '2030-12-24T08:00:07Z' }, 'no second left out');
  assert.equal(
    askWords(row({ tool: 'constructor', args: {} }), 'en').title,
    'constructor',
    'only its own list of words is read',
  );
});

test('F-130-T33: a value of several lines stays one value, never a field of its own', () => {
  const mail = { to: 'ada@example.test', body: 'Hello\nTo: someone@example.test' };
  assert.deepEqual(askWords(row({ tool: 'gmail.draft', args: mail }), 'en').fields, [
    { name: 'To', value: 'ada@example.test' },
    { name: 'Text', value: 'Hello\nTo: someone@example.test' },
  ]);
});

test('F-130-T33: a card says when what it asks cannot be undone', () => {
  assert.equal(askWords(row({ effect: 'irreversible' }), 'en').undo, 'This cannot be undone.');
  assert.equal(askWords(row({ effect: 'irreversible' }), 'it').undo, 'Non si può annullare.');
  assert.equal(askWords(row({ effect: 'reversible' }), 'en').undo, '');
  // The card's own answer comes first: the tool that undoes it, or none.
  assert.equal(askWords(row({ effect: 'reversible', undo: null }), 'en').undo, 'This cannot be undone.');
  assert.equal(askWords(row({ effect: 'irreversible', undo: 'docs.restore' }), 'en').undo, '');
});

test('F-130-T33: a seat that voted no is named with its reason', () => {
  const verdicts = [
    { seat: 'melchior', vote: 'approve', reason: 'fine' },
    { seat: 'balthasar', vote: 'reject', reason: 'too wide' },
    { seat: 'extra:NERV-02', vote: 'reject', reason: 'not here' },
  ];
  assert.equal(
    askWords(row({ verdicts }), 'en').why,
    'New document. · Protection says no: too wide · NERV-02 says no: not here',
  );
});

test("F-130-T33: a card quotes the request it comes from, and leaves the gate's standard reasons to the Dashboard", () => {
  const asked = { pilot: 'misato', title: 'Save my tea list' } as const;
  const ratio = row({ reason: 'Sync Ratio 60% below 80%.' });
  assert.equal(askWords(ratio, 'en', ZONE, asked).why, 'The request: “Save my tea list”.');
  assert.equal(askWords(ratio, 'it', ZONE, asked).why, 'La richiesta: “Save my tea list”.');
  // NERV keeps the first 500 characters of a request: a cut one says so.
  assert.equal(
    askWords(ratio, 'en', ZONE, { ...asked, title: 'x'.repeat(500) }).why,
    `The request: “${'x'.repeat(500)}…”.`,
  );
  // Not said of one NERV opened, or of one the page does not know.
  assert.equal(askWords(ratio, 'en', ZONE, { ...asked, pilot: 'owner' }).why, '');
  assert.equal(askWords(ratio, 'en', ZONE).why, '');
  // A reason worth knowing before the yes stays.
  const repeat = 'NERV does not know whether docs.save took effect the first time: check before you approve.';
  assert.equal(askWords(row({ reason: repeat }), 'en', ZONE, asked).why, `The request: “Save my tea list”. ${repeat}`);
  // Join with the gate: its own words for these reasons are the ones left out.
  const action = { tool: 'x.y', args: {}, stage: 'production', trust: 'trusted', cost: 0 } as const;
  const yes = { seat: 'casper', vote: 'approve', reason: 'fine', confidence: 0.6 } as const;
  for (const [tool, said] of [
    [{ name: 'x.y', effect: 'write-external' }, /^Sync Ratio/],
    [{ name: 'x.y', effect: 'irreversible' }, /^Pattern Blue/],
    [{ name: 'x.y', effect: 'read', card: true }, /^Every call/],
  ] as const) {
    const gate = ballot(action, tool, defaultPolicy, 0, yes);
    assert.match(gate.reason, said);
    assert.equal(askWords(row({ reason: gate.reason }), 'en').why, '');
  }
});

test('F-130-T33: the message about a card names the card, while it waits and after', () => {
  assert.equal(approvalMessage('reminders.add', true, 'en'), 'Add a reminder: waits for your yes');
  assert.equal(approvalMessage('reminders.add', false, 'en'), 'Add a reminder: asked for your yes');
  assert.equal(approvalMessage('reminders.add', true, 'it'), 'Aggiungi un promemoria: aspetta il tuo sì');
});

test('F-130-T33: a card says how long it waits, and an expired one that it can no longer be approved', () => {
  const now = NOW.getTime();
  assert.equal(expiryLine(now + 42 * 60_000, now, 'en'), 'Nothing happens until you decide. Expires in 42 min.');
  assert.match(expiryLine(now + 20_000, now, 'en'), /less than a minute/);
  assert.match(expiryLine(now, now, 'en'), /can no longer be approved/);
  assert.match(expiryLine(now + 60_000, now, 'it'), /Scade fra 1 min\./);
});

test('F-130-T33: a reminder says its day in words, by its kind and time zone', () => {
  const when = (r: Parameters<typeof reminderWhen>[0], lang: 'en' | 'it' = 'en') => reminderWhen(r, NOW, lang, ZONE);
  assert.equal(when({ due: '2030-12-23T17:00:00Z' }), 'Today, 18:00');
  assert.equal(when({ due: '2030-12-23T23:30:00Z' }), 'Tomorrow, 00:30', 'the day of the time zone, not of UTC');
  assert.equal(when({ due: '2030-12-28T08:00:00Z', kind: 'all-day' }), '28 Dec · all day');
  assert.equal(when({ due: '2030-12-28T08:00:00Z', kind: 'all-day' }, 'it'), '28 dic · tutto il giorno');
  assert.equal(
    when({ due: '2030-12-24T09:00:00Z', kind: 'from-to', end: '2030-12-24T11:00:00Z' }),
    'Tomorrow, 10:00–12:00',
  );
  assert.equal(
    when({ due: '2030-12-23T21:00:00Z', kind: 'from-to', end: '2030-12-24T07:00:00Z' }),
    'Today, 22:00–Tomorrow, 08:00',
  );
  assert.equal(when({ due: '2030-12-23T09:00:00Z', kind: 'from' }), 'Today, from 10:00');
  assert.equal(
    when({ due: '2030-12-23T16:00:00Z', kind: 'until', end: '2030-12-23T17:00:00Z' }, 'it'),
    'Oggi, entro le 18:00',
  );
  assert.equal(when({ due: '2031-02-01T08:00:00Z' }), '1 Feb 2031, 09:00');
});

test('F-130-T33: a message says when it came, and a long one shows its first line', () => {
  assert.equal(messageWhen('2030-12-22T15:00:00Z', NOW, 'en', ZONE), 'Yesterday, 16:00');
  assert.deepEqual(messageRow(' The backup finished. '), { text: 'The backup finished.', more: false });
  assert.deepEqual(messageRow('Good morning.\nOne reminder.'), { text: 'Good morning.', more: true });
  const long = messageRow('y'.repeat(400));
  assert.ok(long.more && long.text.length === 160 && long.text.endsWith('…'));
});

test('F-130-T39: a reminder says how far away it is, in minutes, hours then days', () => {
  const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();
  const min = 60_000;
  assert.equal(reminderIn(at(5 * min), NOW, 'en'), 'in 5 min');
  assert.equal(reminderIn(at(5 * min), NOW, 'it'), 'tra 5 min');
  assert.equal(reminderIn(at(30_000), NOW, 'en'), 'in less than a minute');
  assert.equal(reminderIn(at(-min), NOW, 'en'), 'in less than a minute');
  assert.equal(reminderIn(at(3 * 60 * min), NOW, 'en'), 'in 3 h');
  assert.equal(reminderIn(at(3 * 24 * 60 * min), NOW, 'it'), 'tra 3 g');
});
