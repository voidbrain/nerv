import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { validateParams } from '../src/rpc.ts';

// F-004-T11: an inbox item can carry one of bricks' five input surfaces; the owner's answer is checked against that
// surface (bricks' validateSurfaceAnswer) and stored as validated data. Nothing acts on it from here: an action it
// leads to goes through the existing approval cards.
const ADMIN = 'a'.repeat(32);
const NOW = new Date('2030-03-04T09:00:00Z');

const choice = {
  version: 1,
  component: 'nerv-choice-card',
  props: {
    title: 'Quale stampante?',
    prompt: 'Scegli dove stampare il supporto.',
    multiple: false,
    allowOther: false,
    options: [
      { id: 'mk4', label: 'Prusa MK4' },
      { id: 'a1', label: 'Bambu A1' },
    ],
  },
};
const order = {
  version: 1,
  component: 'nerv-order-card',
  props: {
    title: 'Ordine dei lavori',
    prompt: 'Metti in ordine.',
    items: [
      { id: 'one', label: 'Uno' },
      { id: 'two', label: 'Due' },
      { id: 'three', label: 'Tre' },
    ],
  },
};
const proposal = {
  version: 1,
  component: 'nerv-proposal-card',
  props: { title: 'Rinomina la lista', summary: 'Spesa diventa Spesa settimanale.' },
};
const ownerCheck = {
  version: 1,
  component: 'nerv-owner-check-card',
  props: { title: 'Controlla il servizio', commands: ['nerv status'], expected: 'Il servizio risponde.' },
};
const form = {
  version: 1,
  component: 'nerv-form-card',
  props: {
    title: 'Batteria nuova',
    fields: [
      { kind: 'number', id: 'cells', label: 'Celle', required: true, min: 1, max: 6 },
      { kind: 'text', id: 'name', label: 'Nome', required: false },
    ],
  },
};

test('F-004-T11: each of the five input surfaces is stored on an inbox item and its valid answer returns as data', () => {
  const s = new Store(':memory:');
  try {
    const cases: [unknown, unknown, unknown][] = [
      [choice, { optionIds: ['a1'], other: null }, { optionIds: ['a1'], other: null }],
      [order, { order: ['three', 'one', 'two'] }, { order: ['three', 'one', 'two'] }],
      [
        proposal,
        { decision: 'postpone', until: '2030-03-10', reason: null },
        { decision: 'postpone', until: '2030-03-10', reason: null },
      ],
      [ownerCheck, { result: 'pass', note: null }, { result: 'pass', note: null }],
      [form, { values: { cells: 4, name: null } }, { values: { cells: 4, name: null } }],
    ];
    for (const [surface, answer, expected] of cases) {
      const item = s.addInboxQuestion('Una domanda del modello.', surface, NOW);
      const page = s.inboxPage(0, 20);
      const entry = page.items.find((i) => i.id === item.id)!;
      assert.deepEqual(entry.surface, surface, 'the inbox page carries the surface');
      assert.equal(entry.answer, null, 'not answered yet');
      const result = s.inboxAnswer(item.id, answer, NOW);
      assert.ok(result.ok, JSON.stringify(result));
      const component = (surface as { component: string }).component;
      assert.deepEqual(result.answer, { component, answer: expected });
      assert.equal(result.answered, NOW.toISOString());
      const after = s.inboxPage(0, 20).items.find((i) => i.id === item.id)!;
      assert.deepEqual(after.answer, { component, answer: expected }, 'the stored answer returns on the page');
      assert.deepEqual(
        s.inboxHistory(0, 20).items.find((i) => i.id === item.id)!.answer,
        { component, answer: expected },
        'and in the history',
      );
    }
    assert.equal(s.approvals().length, 0, 'an answer creates no card and runs nothing by itself');
  } finally {
    s.close();
  }
});

test('F-004-T11: invalid answers are refused with a reason and nothing is stored', () => {
  const s = new Store(':memory:');
  try {
    const invalid: [unknown, unknown][] = [
      [choice, { optionIds: ['ender3'], other: null }],
      [choice, { optionIds: ['mk4', 'a1'], other: null }],
      [choice, { optionIds: [], other: 'Altro' }],
      [choice, { optionIds: ['mk4'] }],
      [choice, { optionIds: ['mk4'], other: null, action: 'print' }],
      [choice, 'mk4'],
      [order, { order: ['one', 'two'] }],
      [order, { order: ['one', 'one', 'two'] }],
      [proposal, { decision: 'postpone', until: '2030-03-01', reason: null }],
      [proposal, { decision: 'approve', until: null, reason: null }],
      [proposal, { decision: 'accept', until: '2030-03-10', reason: null }],
      [ownerCheck, { result: 'maybe', note: null }],
      [ownerCheck, { result: 'fail', note: '  spazi  ' }],
      [form, { values: { cells: 9, name: null } }],
      [form, { values: { cells: null, name: null } }],
      [form, { values: { cells: '4', name: null } }],
    ];
    for (const [surface, answer] of invalid) {
      const item = s.addInboxQuestion('Una domanda.', surface, NOW);
      const result = s.inboxAnswer(item.id, answer, NOW);
      assert.equal(result.ok, false, JSON.stringify(answer));
      assert.ok(!result.ok && result.error === 'invalid' && result.reason.length > 0);
      assert.equal(s.inboxPage(0, 20).items.find((i) => i.id === item.id)!.answer, null, 'nothing stored');
    }
  } finally {
    s.close();
  }
});

test('F-004-T11: an item answers once; an unknown item or one with no surface is not found', () => {
  const s = new Store(':memory:');
  try {
    const item = s.addInboxQuestion('Quale stampante?', choice, NOW);
    assert.ok(s.inboxAnswer(item.id, { optionIds: ['mk4'], other: null }, NOW).ok);
    const again = s.inboxAnswer(item.id, { optionIds: ['a1'], other: null }, NOW);
    assert.deepEqual(again.ok ? null : again.error, 'answered');
    assert.deepEqual(s.inboxPage(0, 5).items[0]!.answer, {
      component: 'nerv-choice-card',
      answer: { optionIds: ['mk4'], other: null },
    });
    const plain = s.addBrief('Solo testo.', NOW);
    const none = s.inboxAnswer(plain.id, { optionIds: ['mk4'], other: null }, NOW);
    assert.equal(none.ok ? null : none.error, 'not-found');
    const unknown = s.inboxAnswer('missing', { optionIds: ['mk4'], other: null }, NOW);
    assert.equal(unknown.ok ? null : unknown.error, 'not-found');
    assert.equal(s.inboxPage(0, 5).items.find((i) => i.id === plain.id)!.surface, undefined, 'plain items unchanged');
  } finally {
    s.close();
  }
});

test('F-004-T11: only the five input surfaces are taken as questions, each checked by bricks', () => {
  const s = new Store(':memory:');
  try {
    const status = {
      version: 1,
      component: 'nerv-status-card',
      props: { title: 'Stato', detail: 'Ok', status: 'ok' },
    };
    assert.throws(() => s.addInboxQuestion('Stato', status, NOW), /input surface/);
    assert.throws(() => s.addInboxQuestion('Rotto', { ...choice, props: { ...choice.props, options: 'mk4' } }, NOW));
    assert.throws(() => s.addInboxQuestion('Ignoto', { version: 1, component: 'nerv-script-card', props: {} }, NOW));
    assert.equal(s.inboxPage(0, 5).items.length, 0, 'a refused surface writes no inbox item');
  } finally {
    s.close();
  }
});

test('F-004-T11 migration: an existing inbox gains the surface table and keeps its rows and rowids', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-inbox-answers-'));
  const path = join(dir, 'nerv.sqlite');
  try {
    const first = new Store(path);
    const old = first.addBrief('Brief di ieri.', NOW);
    first.db.exec('DROP TABLE inbox_surfaces');
    first.close();
    const raw = new DatabaseSync(path);
    const before = raw.prepare('SELECT rowid AS sequence, id, message FROM deliveries').all();
    raw.close();
    const s = new Store(path);
    try {
      assert.deepEqual(s.db.prepare('SELECT rowid AS sequence, id, message FROM deliveries').all(), before);
      const entry = s.inboxPage(0, 5).items.find((i) => i.id === old.id)!;
      assert.equal(entry.surface, undefined);
      const item = s.addInboxQuestion('Quale stampante?', choice, NOW);
      assert.ok(s.inboxAnswer(item.id, { optionIds: ['a1'], other: null }, NOW).ok);
    } finally {
      s.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('F-004-T11 join: the owner answers through POST /api/inbox/:id/answer; invalid answers are 400 and stored nothing', async () => {
  const s = new Store(':memory:');
  const server = makeServer(s, ADMIN);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (id: string, body: unknown, token = ADMIN) =>
    fetch(`${origin}/api/inbox/${id}/answer`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    const item = s.addInboxQuestion('Controlla il servizio.', ownerCheck);
    const noAuth = await fetch(`${origin}/api/inbox/${item.id}/answer`, { method: 'POST', body: '{}' });
    assert.equal(noAuth.status, 401);
    const bad = await post(item.id, { answer: { result: 'maybe', note: null } });
    assert.equal(bad.status, 400);
    assert.match(((await bad.json()) as { error: string }).error, /pass or fail/);
    const missing = await post('missing', { answer: { result: 'pass', note: null } });
    assert.equal(missing.status, 404);
    const ok = await post(item.id, { answer: { result: 'fail', note: 'Non risponde.' } });
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as { answer: unknown; answered: string };
    assert.deepEqual(body.answer, {
      component: 'nerv-owner-check-card',
      answer: { result: 'fail', note: 'Non risponde.' },
    });
    const again = await post(item.id, { answer: { result: 'pass', note: null } });
    assert.equal(again.status, 409);
    const page = (await (
      await fetch(`${origin}/api/inbox/page?after=0&limit=5`, { headers: { Authorization: 'Bearer ' + ADMIN } })
    ).json()) as { items: { id: string; answer: unknown }[] };
    assert.deepEqual(page.items.find((i) => i.id === item.id)!.answer, body.answer);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    s.close();
  }
});

test('F-004-T11 review: the answer route refuses an extra key, a missing answer and bad JSON with 400', async () => {
  const s = new Store(':memory:');
  const server = makeServer(s, ADMIN);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const raw = (id: string, body: string) =>
    fetch(`${origin}/api/inbox/${id}/answer`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
      body,
    });
  try {
    const item = s.addInboxQuestion('Controlla il servizio.', ownerCheck);
    const valid = { result: 'pass', note: null };
    for (const body of [
      JSON.stringify({ answer: valid, action: 'deploy' }),
      JSON.stringify({}),
      JSON.stringify({ reply: valid }),
      '{"answer":',
      'not json',
      JSON.stringify([valid]),
    ]) {
      const res = await raw(item.id, body);
      assert.equal(res.status, 400, body);
    }
    assert.equal(s.inboxPage(0, 5).items[0]!.answer, null, 'nothing stored');
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    s.close();
  }
});

test('F-004-T11 review: the nervous RPC inbox.answer takes only an answer of the five shapes within their bounds', () => {
  const ok = [
    { optionIds: ['a1'], other: null },
    { order: ['one', 'two'] },
    { decision: 'postpone', until: '2030-03-10', reason: 'Dopo il rilascio.' },
    { result: 'fail', note: 'Non risponde.' },
    { values: { cells: 4, name: 'Lipo', day: null } },
  ];
  for (const answer of ok) validateParams('inbox.answer', { id: 'abc', answer });
  const bad: unknown[] = [
    'mk4',
    ['mk4'],
    42,
    null,
    { optionIds: ['a1'], other: null, action: 'print' },
    { optionIds: Array.from({ length: 21 }, (_, i) => 'o' + i), other: null },
    { order: Array.from({ length: 51 }, (_, i) => 'i' + i) },
    { order: ['x'.repeat(121)] },
    { decision: 'accept', until: null, reason: 'r'.repeat(501) },
    { result: 'pass', note: 'n'.repeat(1001) },
    { values: Object.fromEntries(Array.from({ length: 13 }, (_, i) => ['f' + i, 1])) },
    { values: { name: 't'.repeat(2001) } },
    { values: { nested: { a: 1 } } },
  ];
  for (const answer of bad)
    assert.throws(() => validateParams('inbox.answer', { id: 'abc', answer }), JSON.stringify(answer).slice(0, 60));
});

test('F-004-T11 review: an answer over the route body bound (8 KB) is refused even when each value is within bricks', () => {
  const s = new Store(':memory:');
  try {
    const long = {
      version: 1,
      component: 'nerv-form-card',
      props: {
        title: 'Note lunghe',
        fields: Array.from({ length: 5 }, (_, i) => ({
          kind: 'text',
          id: 'n' + i,
          label: 'Nota ' + i,
          required: true,
          maxLength: 2000,
        })),
      },
    };
    const item = s.addInboxQuestion('Scrivi le note.', long, NOW);
    const answer = { values: Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['n' + i, 'x'.repeat(2000)])) };
    const result = s.inboxAnswer(item.id, answer, NOW);
    assert.equal(result.ok ? null : result.error, 'invalid');
    assert.match(result.ok ? '' : result.reason, /too large/);
  } finally {
    s.close();
  }
});
