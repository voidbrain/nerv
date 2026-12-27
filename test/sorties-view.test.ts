// F-130-T06: the sorties list and Misato's plan of the workspace. The view model against the real sorties query (the
// join: the newest page, an older page and a search's matches merge into the list the panel shows, and the detail of
// one sortie becomes its plan), and the filter, search and empty lines as the old page. Neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { toSortie, type FeedSortie, type SortieRow } from '../src/dashboard-view.ts';
import {
  inFilter,
  markWords,
  matchesSearch,
  mergeSorties,
  originLabel,
  sortieCost,
  planView,
  searchNote,
  spearText,
  sortiesEmpty,
  sortiesLine,
  type FeedSortieDetail,
  rowWhen,
} from '../src/sorties-view.ts';
import { thinkingBySortie } from '../src/pilots-view.ts';
import { LiveFeed } from '../web/src/live-feed.ts';
import { Session } from '../web/src/session.ts';

const noTimers = { set: () => null, clear: () => {} };
const storage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
};

test('F-130-T06 join: the sorties query pages, searches and explains a sortie as the panel shows it', async () => {
  const store = new Store(':memory:');
  const token = 's'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const http: typeof fetch = (input, init) => fetch(origin + String(input), init);
  try {
    const ids: string[] = [];
    for (let i = 0; i < 23; i++) {
      ids.push(store.ledger.openSortie('owner', i === 0 ? 'Neutral kite errand' : `Neutral sortie ${i}`, 'trusted'));
      await new Promise((done) => setTimeout(done, 2));
    }
    store.ledger.close(ids[1]!, 'failed');
    store.runAction(ids[22]!, {
      tool: 'reminders.add',
      args: { title: 'Neutral reminder', due: '2099-01-01T08:00:00Z' },
      stage: 'prototype',
    });
    const session = new Session({
      fetch: http,
      appStorage: storage,
      tabStorage: storage,
      installed: false,
      userAgent: 'Mozilla/5.0 (Macintosh)',
    });
    await session.signIn(token);
    const feed = new LiveFeed(session, http, noTimers, '2026-11-25T00:00:00.000Z');
    await feed.refresh();
    assert.equal(feed.sorties().length, 20, 'the feed reads the newest 20');
    assert.ok(!feed.sorties().some((s) => s.title === 'Neutral kite errand'));

    // Load older sorties: the page before the oldest shown, merged once, newest first.
    const oldest = feed.sorties().at(-1)!;
    const older = (
      (await session.request(`sorties?limit=50&before=${encodeURIComponent(oldest.created)}`)) as FeedSortie[]
    ).map(toSortie);
    assert.equal(older.length, 3);
    const all = mergeSorties(feed.sorties(), older, feed.sorties());
    assert.equal(all.length, 23);
    assert.equal(all[0]!.realId, ids[22]);
    assert.equal(all.at(-1)!.title, 'Neutral kite errand');
    assert.equal(sortiesLine(all, all.length, '', 'en'), '22 in flight · 23 shown');
    assert.deepEqual(
      all.filter((s) => inFilter(s, 'problem')).map((s) => s.realId),
      [ids[1]],
    );
    assert.deepEqual(
      all.filter((s) => inFilter(s, 'waiting')).map((s) => s.realId),
      [ids[22]],
    );

    // Search: the service finds the match in all history, the box keeps the loaded rows that match.
    const found = ((await session.request('sorties?limit=50&q=kite')) as FeedSortie[]).map(toSortie);
    const searched = mergeSorties(feed.sorties(), found).filter((s) => matchesSearch(s, 'KITE errand'));
    assert.deepEqual(
      searched.map((s) => s.title),
      ['Neutral kite errand'],
    );
    assert.equal(sortiesLine(all, 1, 'kite', 'it'), '22 in volo · 1 corrispondenza');

    // The detail: the plan and the current action's ballot.
    const plan = planView((await session.request('sorties/' + ids[22])) as FeedSortieDetail, 'en');
    assert.deepEqual(
      plan.actions.map((a) => [a.n, a.tool, a.status]),
      [[1, 'reminders.add', 'WAITING']],
    );
    assert.equal(plan.current?.outcome, 'approval');
    assert.equal(plan.current?.tone, 'warn');
    assert.deepEqual(plan.current?.sync, { value: 60, ok: false, formula: 'effect 1 × stage 0.6' });
    assert.ok(plan.current?.verdicts.some((v) => v.text === 'RULES: Effect class write-local.'));
    assert.deepEqual(planView((await session.request('sorties/' + ids[3])) as FeedSortieDetail, 'en'), {
      actions: [],
      current: null,
    });
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
  }
});

test('F-130-T42 join: a row says where its sortie came from and the last line of the reply, never the chat id', async () => {
  const store = new Store(':memory:');
  const token = 's'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    const open = (source: string, title: string, conversation?: string) => {
      const id = store.ledger.openSortie(source, title, 'trusted');
      if (conversation) store.ledger.note(id, 'misato.request', { text: title, conversation });
      return id;
    };
    // Long enough never to be part of a sortie's random id, which the answer carries too.
    const chat = '987654321012';
    const phone = open('misato', 'Neutral phone request', `telegram:${chat}`);
    const base = open('misato', 'Neutral base request', 'kaji:base-02-7f');
    const brief = open('hyuga', 'Neutral brief');
    const page = open('misato', 'Neutral page request', 'dashboard:7f');
    const shell = open('misato', 'Neutral terminal request', 'cli');
    const errand = open('owner', 'Neutral errand');
    const desk = open('misato', 'Neutral panel request', `panel:${'7f'.repeat(15)}`);
    store.db.prepare('UPDATE sorties SET spent=0.0125 WHERE id=?').run(phone);
    // Only Misato's own turn writes a reply: the test records one as that turn does.
    const reply = 'misato.reply' as 'misato.request';
    store.ledger.note(phone, reply, { text: 'An earlier reply' });
    store.ledger.note(phone, reply, { text: 'First line\nThe kite is packed.\n\n' });
    const response = await fetch(`http://127.0.0.1:${address.port}/api/sorties?limit=20`, {
      headers: { authorization: 'Bearer ' + token },
    });
    const body = await response.text();
    assert.ok(!body.includes(chat), 'the chat id stays in the service');
    const rows = new Map((JSON.parse(body) as FeedSortie[]).map((s) => [s.id, toSortie(s)]));
    const origins = (language: 'en' | 'it', eva: boolean) =>
      [phone, base, brief, page, shell, errand, desk].map((id) => originLabel(rows.get(id)!.origin, language, eva));
    assert.deepEqual(origins('en', false), ['Telegram', 'from base-02', 'the brief', '', '', '', '']);
    assert.equal(rows.get(desk)!.origin, 'panel', 'a desk panel is not the page');
    assert.deepEqual(origins('it', true), [
      'Telegram',
      'da base-02',
      'Hyuga',
      'dashboard',
      'terminale',
      '',
      'pannello',
    ]);
    // B-405-T03: under Eva a row says its cost where the ledger has one.
    assert.deepEqual(
      [phone, page].map((id) => sortieCost(rows.get(id)!.spent)),
      ['$0.013', ''],
    );
    assert.equal(rows.get(phone)!.reply, 'The kite is packed.');
    assert.equal(rows.get(page)!.reply, undefined);
    assert.ok(matchesSearch(rows.get(phone)!, 'packed'), 'the search reads the reply too');
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
  }
});

test('F-130-T42: the searched words are marked, whatever their case, and special characters are plain text', () => {
  assert.deepEqual(markWords('Pack the Kite (red)', 'kite (red'), [
    { text: 'Pack the ', hit: false },
    { text: 'Kite', hit: true },
    { text: ' ', hit: false },
    { text: '(red', hit: true },
    { text: ')', hit: false },
  ]);
  assert.deepEqual(markWords('Kite', ' '), [{ text: 'Kite', hit: false }]);
  assert.equal(searchNote('kite', 1, 'en'), '“kite” from the search in Sorties: 1 match here.');
  assert.equal(searchNote('kite', 0, 'it'), '“kite” dalla ricerca in Sortite: 0 corrispondenze qui.');
});

test('F-130-T42: who thinks now is told for each sortie', () => {
  const entry = {
    id: 't1',
    pilot: 'Misato',
    role: 'planner',
    model: 'neutral-model',
    startedAt: '2026-12-26T09:00:00Z',
  };
  const body = {
    thinking: [
      { ...entry, sortieId: 'r1' },
      { ...entry, id: 't2' },
    ],
  };
  assert.deepEqual(
    [...thinkingBySortie(body, 'it', false)],
    [['r1', [{ id: 't1', text: 'Pianificatore (neutral-model)', startedAt: entry.startedAt }]]],
  );
  assert.equal(thinkingBySortie(null, 'en', true).size, 0);
});

const row = (over: Partial<SortieRow>): SortieRow =>
  ({ id: 'S-1', realId: 'r1', title: 'Neutral', status: 'done', why: '', created: '', ...over }) as SortieRow;

test('F-130-T06: filters, search words and the empty lines read as on the old page', () => {
  assert.ok(inFilter(row({ status: 'stood-down' }), 'problem'));
  assert.ok(!inFilter(row({ status: 'waiting' }), 'active'));
  assert.ok(inFilter(row({ status: 'waiting' }), 'all'));
  assert.ok(matchesSearch(row({ id: 'S-1A2B', why: 'Waits for you' }), 's-1a2b waits'));
  assert.ok(!matchesSearch(row({ title: 'Kite' }), 'kite map'));
  assert.equal(sortiesEmpty(0, 'all', '', 'en').startsWith('No sorties yet.'), true);
  assert.equal(
    sortiesEmpty(3, 'problem', 'kite', 'en'),
    'No sortie matches “kite” in all history among the failed or stopped ones. Try another word, or press Esc in the box to clear it.',
  );
  assert.equal(sortiesEmpty(3, 'done', '', 'it'), 'Nessuna sortita tra quelle fatte adesso.');
});

test('B-405: a row says when its sortie started, as the old page: the time, yesterday, or the day', () => {
  const now = new Date(2026, 11, 23, 13, 0).getTime();
  const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 5).getTime();
  assert.equal(rowWhen(at(23, 9), now, 'en'), '09:05');
  assert.equal(rowWhen(at(22, 23), now, 'en'), 'yesterday 23:05');
  assert.equal(rowWhen(at(22, 23), now, 'it'), 'ieri 23:05');
  assert.equal(rowWhen(at(20, 9), now, 'en'), '20 Dec 09:05');
});

test('F-130-T37: what a stopped sortie had already changed is named with its undo; what only read is not', () => {
  const action = (id: string, tool: string, effect: string) => ({ id, tool, status: 'done', ballot: { effect } });
  const detail = [action('a', 'reminders.list', 'read'), action('b', 'gmail.send', 'irreversible')];
  const d = { id: 'x', title: 'Neutral', source: 'owner', status: 'open', detail } as unknown as FeedSortieDetail;
  const happened = [
    { actionId: 'a', tool: 'reminders.list', inverse: null },
    { actionId: 'b', tool: 'gmail.send', inverse: null },
  ];
  assert.equal(
    spearText(d, { revoked: 1, stoodDown: 2, happened }, 'en'),
    'Stopped: 1 grant revoked, 2 cards stood down. Already done: gmail.send (no undo).',
  );
  assert.equal(
    spearText(d, { revoked: 0, stoodDown: 0, happened: happened.slice(0, 1) }, 'en'),
    'Stopped: 0 grants revoked, 0 cards stood down. Nothing had been changed yet.',
  );
  assert.equal(
    spearText(d, { revoked: 0, stoodDown: 1, happened: [] }, 'it'),
    'Fermata: 0 permessi revocati, 1 scheda ritirata. Niente era ancora cambiato.',
  );
});
test('F-130-T37: a stop says what ended before it, what still runs or failed, and what another base may still do', () => {
  const action = (id: string, status: string, tool = 'reminders.add') => ({
    id,
    tool,
    status,
    ballot: { effect: 'write-local' },
  });
  const detail = [
    action('a', 'done'),
    action('b', 'proposed', 'browser.click'),
    action('c', 'failed', 'gmail.send'),
    action('d', 'done', 'kaji.run'),
  ];
  const d = { id: 'abcd-1', title: 'Neutral', source: 'owner', status: 'open', detail } as unknown as FeedSortieDetail;
  const all = [
    { actionId: 'a', tool: 'reminders.add', inverse: 'reminders.cancel' },
    { actionId: 'b', tool: 'browser.click', inverse: null },
    { actionId: 'c', tool: 'gmail.send', inverse: null },
    { actionId: 'd', tool: 'kaji.run', inverse: null },
  ];
  const none = { revoked: 0, stoodDown: 0 };
  assert.equal(
    spearText(d, { ...none, ended: 'done', happened: [] }, 'en'),
    'S-ABCD had already ended. Nothing was stopped or changed.',
  );
  assert.equal(
    spearText(d, { ...none, ended: 'failed', happened: [] }, 'it'),
    'S-ABCD era già finita. Niente è stato fermato o cambiato.',
  );
  assert.equal(
    spearText(d, { ended: 'failed', revoked: 0, stoodDown: 1, happened: [], remotePending: 1 }, 'en'),
    'S-ABCD had already ended. What it had left was withdrawn: 0 grants revoked, 1 card stood down. 1 request for another base is being cancelled; it may still happen there.',
  );
  assert.equal(
    spearText(d, { ...none, happened: all.slice(0, 3) }, 'en'),
    'Stopped: 0 grants revoked, 0 cards stood down. Already done: reminders.add (undo: reminders.cancel). Still running, it may finish: browser.click. Failed, it may have changed something: gmail.send.',
  );
  assert.equal(
    spearText(d, { ...none, happened: all.slice(3), remotePending: 1 }, 'en'),
    'Stopped: 0 grants revoked, 0 cards stood down. 1 request for another base is being cancelled; it may still happen there.',
  );
  assert.equal(
    spearText(d, { ...none, happened: all.slice(3), remotePending: 2 }, 'it'),
    'Fermata: 0 permessi revocati, 0 schede ritirate. 2 richieste per un’altra base sono in annullamento; possono ancora avvenire lì.',
  );
});
