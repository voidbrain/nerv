// F-130-T05: Misato's apartment and the at-a-glance strip of the workspace. The view model against the real approval
// handler (the join: the service's cards become the cards the panel shows, and a decision posted from them goes
// through the service's Scrolls), and the strip's tiles as the old page's renderQuestions. Neutral invented data.
import { describe, it, test } from 'node:test';
import assert from 'node:assert/strict';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { toApproval, type ApprovalRow, type SortieRow } from '../src/dashboard-view.ts';
import {
  askedAgo,
  cardOrder,
  expiresIn,
  glanceTiles,
  needCards,
  seatLabel,
  syncFormula,
  type GlanceInput,
  type MemoryCard,
  type SingleCard,
} from '../src/needs-view.ts';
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

test('F-130-T05 join: the service cards become the panel cards and a decision goes through the service', async () => {
  const store = new Store(':memory:');
  const token = 'n'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = `http://127.0.0.1:${address.port}`;
  const http: typeof fetch = (input, init) => fetch(origin + String(input), init);
  try {
    const facts = store.ledger.openSortie('owner', 'Neutral facts', 'trusted');
    store.runAction(facts, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
    store.runAction(facts, {
      tool: 'memory.remember',
      args: { text: 'Ada lives in Rom', suggestedText: 'Ada lives in Rome' },
      stage: 'prototype',
    });
    const errand = store.ledger.openSortie('owner', 'Neutral errand', 'trusted');
    store.runAction(errand, {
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

    const cards = needCards(feed.approvals(), feed.sorties(), 'en');
    assert.equal(cards.length, 2, 'two facts of one sortie make one card; the reminder its own');
    const [memory, single] = cards;
    assert.ok(memory?.kind === 'memory' && single?.kind === 'single');
    assert.equal(memory.sortieTitle, 'Neutral facts');
    assert.deepEqual(
      memory.facts.map((f) => [f.text, f.fix]),
      [
        ['Ada likes tea', null],
        ['Ada lives in Rom', 'Ada lives in Rome'],
      ],
    );
    assert.equal(single.tool, 'reminders.add');
    assert.equal(single.sortieTitle, 'Neutral errand');
    assert.deepEqual(single.sync, { value: 60, ok: false, formula: 'effect 1 × stage 0.6' });
    assert.ok(single.verdicts.some((v) => v.label === 'RULES' && v.mark === '✓'));
    assert.match(single.reason, /Sync Ratio 60% below 80%/);
    // B-405: the undo and the time asked are the service's own, not a list kept in the page.
    assert.equal(single.undo, 'reminders.cancel');
    assert.ok(Math.abs(Date.now() - single.asked!) < 60_000, 'when NERV asked');

    // The decision the panel posts: the service applies it, and the next read has one card less.
    const decided = (await session.request('approvals/' + single.id, {
      method: 'POST',
      body: JSON.stringify({ decision: 'reject' }),
    })) as { decision?: string };
    assert.equal(decided.decision, 'reject');
    const fix = memory.facts[1]!;
    await session.request('approvals/' + fix.id, {
      method: 'POST',
      body: JSON.stringify({ decision: 'approve', useSuggestedFix: true }),
    });
    await feed.refresh();
    const left = needCards(feed.approvals(), feed.sorties(), 'en');
    assert.deepEqual(
      left.map((c) => [c.kind, c.id]),
      [['single', memory.facts[0]!.id]],
      'a lone fact left is a single card',
    );
    assert.equal(left[0]?.kind === 'single' && left[0].fix, null);
    assert.equal(left[0]?.kind === 'single' && left[0].undo, 'memory.forget');
  } finally {
    await new Promise((done) => {
      server.close(() => done(undefined));
      server.closeAllConnections();
    });
    store.close();
  }
});

const approval = (over: Partial<ApprovalRow> = {}): ApprovalRow => ({
  ...toApproval({
    id: 'ap-1',
    card: {
      sortieId: 'ffee0000-0000-4000-8000-000000000002',
      actionId: 'act-1',
      tool: 'reminders.add',
      args: { title: 'Neutral' },
      effect: 'write-local',
      pattern: 'green',
      reason: 'new tool',
      expires: '2026-11-25T09:00:00.000Z',
    },
    expires: '2026-11-25T09:00:00.000Z',
    decision: null,
  }),
  ...over,
});

test('F-130-T05: seats, Sync Ratio and the expiry read as on the old page, in both languages', () => {
  assert.equal(seatLabel('balthasar', 'en'), 'PROTECT');
  assert.equal(seatLabel('casper', 'it'), 'INTENTO');
  assert.equal(seatLabel('extra:NERV-02', 'en'), 'NERV-02');
  assert.equal(syncFormula({ effect: 1, stage: 0.6, casper: 0.9 }, 'it'), 'effetto 1 × fase 0.6 × Casper 0.9');
  assert.deepEqual(expiresIn(10_000 + 61_000, 10_000), { text: '1:01', soon: true });
  assert.deepEqual(expiresIn(0, 10_000), { text: '0:00', soon: true });
  assert.deepEqual(expiresIn(20 * 60_000, 0), { text: '20:00', soon: false });
  const [card] = needCards(
    [
      approval({
        sync: { value: 90, inputs: { effect: 1, stage: 0.9 } },
        verdicts: [{ seat: 'casper', vote: 'reject', reason: 'odd', confidence: 0.7, shadow: true }],
      }),
    ],
    [],
    'it',
  );
  assert.ok(card?.kind === 'single');
  assert.deepEqual(card.sync, { value: 90, ok: true, formula: 'effetto 1 × fase 0.9' });
  assert.deepEqual(card.verdicts, [{ label: 'INTENTO 0.7 (ombra)', mark: '✗', vote: 'reject', reason: 'odd' }]);
});

test('B-405: a card says what undoes its action, that nothing does, or nothing when the service does not say', () => {
  const undo = (over: Partial<ApprovalRow>) => {
    const [c] = needCards([approval(over)], [], 'en');
    return c?.kind === 'single' ? c.undo : 'no card';
  };
  assert.equal(undo({ undo: 'reminders.cancel' }), 'reminders.cancel');
  assert.equal(undo({ undo: null }), null);
  assert.equal(undo({}), undefined, 'an answer without it claims nothing');
});

test('B-405: an action asked of another base has the undo of the tool it runs there', () => {
  const store = new Store(':memory:');
  try {
    const id = store.ledger.openSortie('owner', 'Neutral remote', 'trusted');
    const card = (tool: string) =>
      store.ledger.db
        .prepare('UPDATE approvals SET card=json_set(card,?,?,?,json(?))')
        .run('$.tool', 'kaji.run', '$.args', JSON.stringify({ tool }));
    store.runAction(id, { tool: 'memory.remember', args: { text: 'Ada likes tea' }, stage: 'prototype' });
    card('reminders.add');
    assert.equal(store.approvals()[0]!.undo, 'reminders.cancel');
    card('gmail.send');
    assert.equal(store.approvals()[0]!.undo, null);
  } finally {
    store.close();
  }
});

test('B-405: under Eva the seats have their MAGI names, in both languages; the time asked reads as on the old card', () => {
  for (const language of ['en', 'it'] as const)
    assert.deepEqual(
      ['melchior', 'balthasar', 'casper', 'extra:NERV-02'].map((s) => seatLabel(s, language, true)),
      ['MELCHIOR', 'BALTHASAR', 'CASPER', 'NERV-02'],
    );
  const rows = [approval({ verdicts: [{ seat: 'melchior', vote: 'approve', reason: 'ok' }] })];
  const label = (eva: boolean) => {
    const [c] = needCards(rows, [], 'en', eva);
    return c?.kind === 'single' && c.verdicts[0]!.label;
  };
  assert.deepEqual([label(false), label(true)], ['RULES', 'MELCHIOR']);
  assert.deepEqual(
    [3_000, 150_000, 5_400_000].map((ms) => askedAgo(0, ms, 'en')),
    ['asked 3 s ago', 'asked 3 min ago', 'asked 1.5 h ago'],
  );
  assert.equal(askedAgo(5_000, 0, 'it'), 'chiesto 0 s fa');
});

const sortie = (over: Partial<SortieRow>): SortieRow =>
  ({ id: 'S-1', realId: 'r1', title: 'Neutral', status: 'done', ended: null, ...over }) as SortieRow;

const glance = (over: Partial<GlanceInput> = {}): GlanceInput => ({
  approvals: [],
  sorties: [],
  delivered: 0,
  reminders: [],
  health: 'ok',
  degraded: [],
  since: Date.parse('2026-11-25T08:00:00Z'),
  now: Date.parse('2026-11-25T10:00:00Z'),
  ...over,
});

test('F-130-T05: the strip counts what needs you, what ended while you were away, what comes next and health', () => {
  const calm = glanceTiles(glance(), 'en');
  assert.deepEqual(
    calm.map((t) => [t.key, t.value, t.detail, t.tone, t.target]),
    [
      ['needs', '0', 'nothing waits for you', 'calm', 'needs'],
      ['away', '0 done', '0 failed · 0 stopped · 0 reminders', 'calm', 'away'],
      ['next', '—', 'nothing scheduled', 'calm', null],
      ['health', 'OK', 'all checks pass', 'calm', 'health'],
    ],
  );
  const busy = glanceTiles(
    glance({
      approvals: [approval(), approval({ id: 'ap-2', tool: 'mail.send' })],
      sorties: [
        sortie({ realId: 'a', status: 'done', ended: Date.parse('2026-11-25T09:00:00Z') }),
        sortie({ realId: 'b', status: 'failed', ended: Date.parse('2026-11-25T09:30:00Z') }),
        sortie({ realId: 'c', status: 'done', ended: Date.parse('2026-11-25T07:00:00Z') }),
      ],
      delivered: 2,
      reminders: [
        { title: 'Past', due: '2026-11-25T09:00:00Z' },
        { title: 'Call Ada', due: '2026-11-26T11:15:00Z' },
      ],
      health: 'degraded',
      degraded: ['local model route down since 09:00'],
    }),
    'it',
  );
  assert.deepEqual(
    busy.map((t) => [t.value, t.detail, t.tone]),
    [
      ['2', 'reminders.add · mail.send', 'alert'],
      ['1 fatte', '1 fallite · 0 fermate · 2 promemoria', 'attn'],
      [busy[2]!.value, 'Call Ada', 'calm'],
      ['degradata', 'una via dei modelli è giù · i promemoria funzionano', 'attn'],
    ],
  );
  assert.match(busy[2]!.value, /^26 nov \d\d:15$/, 'another day shows its day');
  assert.equal(glanceTiles(glance({ health: 'issue' }), 'en')[3]!.detail, 'a process is down');
});

test('F-223-T04: a lane card keeps Approve, disabled, with the reason "Approve in Telegram"; other cards unchanged', () => {
  // Owner 2026-12-14: "disable or hide, but keep it" (only a Telegram tap turns a lane on, F-223-T09).
  for (const [language, words] of [
    ['en', 'Approve in Telegram'],
    ['it', 'Approva su Telegram'],
  ] as const) {
    const [lane, other] = needCards(
      [approval({ id: 'A-lane', tool: 'lane.approve' }), approval({ id: 'A-other', tool: 'reminders.add' })],
      [],
      language,
    );
    assert.ok(lane?.kind === 'single' && other?.kind === 'single');
    assert.equal(lane.approveOnlyIn, words);
    assert.equal(other.approveOnlyIn, null);
  }
});

// F-191-T10: the Land card names its PR, so on a phone it is confirmed by a swipe (🧱 Bricks bx-swipe-confirm) with a
// tap as the other way; every other card has none. Neutral invented data.
describe('F-191-T10 the Land card', () => {
  const row = (tool: string) => ({
    id: 'a1',
    sortie: 'S-0001',
    sortieId: 's1',
    tool,
    args: { repo: 'alpha', pr: 12, head: 'c'.repeat(40) },
    effect: 'write-external',
    pattern: 'blue',
    reason: 'Every call of this tool waits for the owner.',
    expires: Date.now() + 60_000,
    sync: null,
    verdicts: [],
  });
  it('a github.land_pr card carries its PR number; Add to train and the others none', () => {
    const [land] = needCards([row('github.land_pr')], [], 'en');
    assert.ok(land?.kind === 'single');
    assert.equal(land.land, 12);
    for (const tool of ['github.train_add', 'github.update_branch']) {
      const [other] = needCards([row(tool)], [], 'en');
      assert.ok(other?.kind === 'single');
      assert.equal(other.land, null, tool);
    }
  });
});

test('B-599: what stands where changes when a card or a fact goes, and when a lone fact becomes a memory card', () => {
  const single = { kind: 'single', id: 's' } as SingleCard;
  const memory = (...ids: string[]) => ({ kind: 'memory', id: ids[0], ids }) as MemoryCard;
  assert.deepEqual(cardOrder([memory('a', 'b'), single]), ['memory:a', 'a', 'b', 'single:s']);
  assert.notEqual(cardOrder([memory('a', 'b')])[0], cardOrder([{ ...single, id: 'a' }])[0]);
});
