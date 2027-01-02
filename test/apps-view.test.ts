// F-265-T05: the words and buttons of the Apps page's cards, and what the waiting tab may be told.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppRow } from '../src/app-row.ts';
import {
  appCard,
  appsIntro,
  backQuestion,
  updateQuestion,
  updateResult,
  isAppAddress,
  isPanelAddress,
  isLoopbackHost,
  isOpeningMessage,
  openProblem,
  panelCard,
  stopQuestion,
} from '../src/apps-view.ts';

const row = (more: Partial<AppRow> = {}): AppRow => ({
  id: 'standin',
  kind: 'mac',
  name: 'Stand-in',
  icon: '🧪',
  what: { en: 'An invented app', it: 'Un’app inventata' },
  address: 'http://127.0.0.1:4390',
  runs: 'on-demand',
  idleMinutes: 30,
  state: 'off',
  buttons: ['open'],
  ...more,
});
const notes = (more: Partial<AppRow>) => (['en', 'it'] as const).map((lang) => appCard(row(more), lang, true).note);

test('F-265-T05: the muted line says how long it runs, or what is wrong', () => {
  assert.deepEqual(notes({}), ['Stops after 30 min unused', 'Si ferma dopo 30 min senza uso']);
  assert.deepEqual(notes({ runs: 'always', idleMinutes: null }), ['Always on', 'Sempre accesa']);
  assert.deepEqual(notes({ idleMinutes: null })[0], 'Stays on until you stop it');
  assert.match(notes({ state: 'port-used', usedBy: null })[0]!, /4390 is used by another program/);
  assert.match(notes({ didNotStart: true, log: '/x/app.log' })[1]!, /Non è partita · registro: \/x\/app\.log/);
  const update = { installed: 'a'.repeat(40), newest: 'b'.repeat(40) };
  assert.equal(notes({ update })[1], 'Spenta · reinstallala dal terminale');
  const late = appCard(row({ state: 'running', update }), 'en', true);
  assert.deepEqual(
    [late.state, late.tone, late.note],
    ['Needs an update', 'warn', 'Running · reinstall it in a terminal'],
  );
});

test('F-265-T05: a website without its own words shows its name alone', () => {
  const site: AppRow = {
    id: 'maps',
    kind: 'site',
    name: 'Maps',
    address: 'https://example.org/',
    state: 'online',
    buttons: ['open'],
  };
  const { heading, what, open } = appCard(site, 'en', false);
  assert.deepEqual({ heading, what, open }, { heading: 'Maps', what: '', open: true });
});

test('F-265-T05: Open shows only where the address leads somewhere', () => {
  assert.equal(appCard(row(), 'en', true).open, true);
  assert.equal(appCard(row(), 'en', false).open, false);
  assert.equal(appCard(row({ buttons: ['update'] }), 'en', true).open, false);
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) assert.ok(isLoopbackHost(host));
  for (const host of ['mac.example.ts.net', '127.0.0.1.example.org', '100.64.0.1', ''])
    assert.ok(!isLoopbackHost(host));
  assert.match(appsIntro({ mac: true, local: 'http://127.0.0.1:4999', apps: [] }, 'it', false), /127\.0\.0\.1:4999/);
  assert.match(appsIntro({ mac: false, apps: [] }, 'en', true), /need a Mac/);
});

test('F-265-T05: Stop asks once more only when something may be lost', () => {
  assert.match(stopQuestion(row({ state: 'running', busy: true }), 'en'), /something unsaved/);
  assert.match(stopQuestion(row({ state: 'not-answering', busy: null }), 'it'), /non può sapere/);
  for (const more of [
    { state: 'running', busy: false },
    { state: 'starting', busy: null },
    { state: 'changed' },
  ] as const)
    assert.equal(stopQuestion(row(more), 'en'), '');
});

test('F-265-T05: the waiting tab goes on, waits, or says why not', () => {
  for (const state of ['running', 'starting', 'not-answering'] as const)
    assert.equal(openProblem(row({ state }), 'en'), '');
  assert.match(openProblem(row({ state: 'off', didNotStart: true }), 'en'), /Did not start/);
  assert.match(openProblem(row({ state: 'off' }), 'en'), /is off/);
  assert.match(openProblem(row({ state: 'changed' }), 'en'), /Changed\. Register it again/);
  assert.notEqual(openProblem(undefined, 'en'), '');
});

test('F-265-T05: the waiting tab goes to an app or a website only', () => {
  const go = (address: string) => isOpeningMessage({ tap: 'a', name: 'A', state: 'go', address });
  for (const address of ['http://127.0.0.1:4390', 'https://example.org/map']) assert.ok(go(address), address);
  for (const address of [
    'javascript:alert(1)',
    'http://127.0.0.1:4390@example.org',
    'http://127.0.0.1:4390/x',
    'http://example.org/',
    ' https://example.org/',
    '//example.org',
    '',
  ]) {
    assert.ok(!isAppAddress(address), address);
    assert.ok(!go(address), address);
  }
  assert.ok(isOpeningMessage({ ask: 'a' }));
  for (const bad of [
    null,
    'go',
    {},
    { ask: 1 },
    { id: 'a', state: 'waiting' },
    { id: 'a', name: 'A', state: 'failed' },
  ])
    assert.ok(!isOpeningMessage(bad), JSON.stringify(bad));
});

/** 22 December in the time zone of this machine, whichever it is: the card writes local time. */
const dec22 = new Date(2026, 11, 22, 14, 5).toISOString();

test('F-265-T07: a late app says what an update brings, or why the last one failed', () => {
  const update = { installed: 'a'.repeat(40), newest: 'b'.repeat(40), seenAt: dec22 };
  const late = { update, buttons: ['open', 'update'] as AppRow['buttons'] };
  assert.deepEqual(notes(late), ['Off · aaaaaaa → bbbbbbb', 'Spenta · aaaaaaa → bbbbbbb']);
  assert.ok(appCard(row(late), 'en', false).update, 'also away from the Mac');
  const [en, it] = notes({ ...late, failed: { why: 'build', detail: '/h/app-updates/standin.log' } });
  assert.equal(en, 'Off · Not updated: the new version could not be built · /h/app-updates/standin.log');
  assert.match(it!, /^Spenta · Non aggiornata: la nuova versione non si è potuta preparare/);
  assert.doesNotMatch(notes({ ...late, failed: { why: 'other', detail: 'EPERM' } })[0]!, /EPERM/);
  const { text, yes } = updateQuestion(row(late), 'en');
  assert.match(
    text,
    /^Installed: aaaaaaa\. Newest known: bbbbbbb, 22 Dec( 2026)? \d\d:05\. Stand-in is off for a moment\. If its page is still open/,
  );
  assert.equal(yes, 'Update');
});

test('F-265-T07: Put back says the version, since when, and where the data goes', () => {
  const back = { version: '1.2.0', since: dec22, folder: '/h/.standin/data-set-aside' };
  const open = row({ state: 'unfinished', buttons: ['back'], back });
  assert.equal(appCard(open, 'en', true).note, 'Put back brings version 1.2.0');
  assert.match(
    backQuestion(open, 'en').text,
    /^Back to version 1\.2\.0\. What was saved since 22 Dec.* is put aside in \/h\/\.standin\/data-set-aside\.$/,
  );
  assert.match(
    backQuestion({ ...open, back: { version: '1.2.0', since: back.since } }, 'it').text,
    /I suoi dati restano come sono/,
  );
});

test('F-265-T07: how it ended is one sentence', () => {
  assert.equal(updateResult(row({ state: 'updating' }), 'en'), '');
  assert.equal(updateResult(row({ version: '1.3.0' }), 'en'), 'Stand-in now has version 1.3.0.');
  const update = { installed: 'a'.repeat(40), newest: 'b'.repeat(40) };
  const failed = row({ update, buttons: ['open', 'update'], failed: { why: 'try' } });
  assert.equal(updateResult(failed, 'en'), 'Stand-in: Off · Not updated: the new version did not answer');
});

test('F-011-T10: a paired panel is a card without a state, opened only at its own page', () => {
  const panel = { id: 'p1', name: 'Desk panel', host: 'desk-1', address: 'http://desk-1.local/nerv' };
  const [en, it] = (['en', 'it'] as const).map((lang) => panelCard(panel, lang));
  assert.equal(en!.heading, '📟 Desk panel');
  assert.deepEqual([en!.state, en!.open, en!.stop, en!.update, en!.back], ['', true, false, false, false]);
  assert.match(en!.note, /desk-1\.local.*same Wi-Fi/);
  assert.match(it!.note, /desk-1\.local.*stesso Wi-Fi/);
  for (const address of [
    'http://desk-1.local/nerv?x=1',
    'http://desk-1.local.example.org/nerv',
    'http://a@desk-1.local/nerv',
    'https://example.org/nerv',
    'javascript:alert(1)',
  ]) {
    assert.equal(isPanelAddress(address), false, address);
    assert.equal(panelCard({ ...panel, address }, 'en').open, false, address);
  }
});
