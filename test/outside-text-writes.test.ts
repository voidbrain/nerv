import test from 'node:test';
import assert from 'node:assert/strict';
import { builtinTools, TAINTED_BY_CONTENT } from '../src/executors.ts';
import { namedSources } from '../src/outside-text.ts';
import { Store } from '../src/store.ts';
import { bundle, card, pages } from '../src/telegram.ts';

/**
 * B-585: while text from outside is in a request, or in the conversation it carries, a change inside NERV waits for the
 * owner's card. His own data (reminders, facts, his own servers) is not such text. All data here is invented.
 */
const DUE = '2099-01-15T09:00:00Z';
const withStore = (run: (store: Store) => void | Promise<void>) => async () => {
  const store = new Store(':memory:');
  try {
    await run(store);
  } finally {
    store.close();
  }
};
const open = (store: Store, title = 'Fixture request') => store.ledger.openSortie('misato', title, 'trusted');
const add = (store: Store, sortieId: string, title = 'Call Ada') =>
  store.runAction(sortieId, { tool: 'reminders.add', args: { title, due: DUE }, stage: 'production' });

test(
  'B-585: after a mail in the same request a new reminder waits for the owner, and the card names the source',
  withStore((store) => {
    const id = open(store);
    store.ledger.intake(id, 'tool:gmail.read', 'tainted');
    const r = add(store, id);
    assert.equal(r.outcome, 'approval');
    assert.match(r.reason, /gmail\.read/);
    assert.equal(store.list().length, 0, 'nothing was written');
    store.decide(r.approvalId!, 'approve');
    assert.equal(store.list().length, 1, 'the approved change runs');
  }),
);

test(
  'B-585: the next messages of that conversation ask too, however long it goes on',
  withStore((store) => {
    let earlier = open(store);
    store.ledger.intake(earlier, 'tool:gmail.read', 'tainted');
    for (let n = 0; n < 6; n++) {
      const next = open(store);
      store.ledger.intake(next, `conversation:${earlier}`, 'tainted');
      earlier = next;
    }
    const r = add(store, earlier);
    assert.equal(r.outcome, 'approval');
    assert.match(r.reason, /gmail\.read/);
  }),
);

test(
  'B-585: every kind of outside text asks, and so does an unknown one',
  withStore((store) => {
    for (const source of [
      'tool:gmail.search',
      'tool:browser.click',
      'mcp:notes.read',
      'kaji:NERV-02:gmail.read',
      'kaji:NERV-02:notes.read',
      'conversation:legacy',
      'legacy:unlabelled-context',
      'tool:sorties.explain',
    ]) {
      const id = open(store);
      store.ledger.intake(id, source, 'tainted');
      assert.equal(add(store, id, `Call ${source}`).outcome, 'approval', source);
    }
    const opened = store.ledger.openSortie('misato', 'Fixture request', 'tainted');
    assert.equal(add(store, opened).outcome, 'approval', 'opened untrusted');
  }),
);

test(
  'B-585: the card of a change that names only an ID says what it is about',
  withStore((store) => {
    const made = store.add('Water the basil', DUE);
    for (const [tool, args] of [
      ['reminders.update', { id: made.id, title: 'Water the mint' }],
      ['reminders.cancel', { ids: [made.id] }],
    ] as const) {
      const id = open(store);
      store.ledger.intake(id, 'tool:gmail.read', 'tainted');
      const r = store.runAction(id, { tool, args, stage: 'production' });
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /Water the basil/);
      assert.match(r.reason, /2099-01-15/);
    }
  }),
);

test(
  "B-585: the owner's own data keeps everyday changes free of cards",
  withStore((store) => {
    store.ledger.setExternal([{ name: 'grow.list_plants', effect: 'read', eva: 'eva-00', mine: true }]);
    for (const source of [
      'tool:reminders.list',
      'tool:memory.recall',
      `memory:${store.memory.add('The owner waters the basil on Mondays', 'owner').id}`,
      'kaji:NERV-02:reminders.list',
      'mcp:fleet.print',
      'mcp:grow.list_plants',
    ]) {
      const first = open(store);
      store.ledger.intake(first, source, 'tainted');
      assert.equal(add(store, first, `Own ${source}`).outcome, 'grant', source);
      const next = open(store);
      store.ledger.intake(next, `conversation:${first}`, 'tainted');
      assert.equal(add(store, next, `Next ${source}`).outcome, 'grant', `after ${source}`);
    }
  }),
);

test(
  'B-585: looking up a request is outside text only when that request held some',
  withStore((store) => {
    const own = open(store, 'Own request');
    store.ledger.intake(own, 'tool:reminders.list', 'tainted');
    const mail = open(store, 'Mail request');
    store.ledger.intake(mail, 'tool:gmail.read', 'tainted');
    for (const [seen, outcome] of [
      [own, 'grant'],
      [mail, 'approval'],
    ] as const) {
      const id = open(store);
      store.runAction(id, { tool: 'sorties.explain', args: { ref: seen.slice(0, 8) }, stage: 'production' });
      assert.equal(add(store, id, `Seen ${outcome}`).outcome, outcome);
    }
  }),
);

test(
  'B-585: reading stays free after outside text',
  withStore((store) => {
    const id = open(store);
    store.ledger.intake(id, 'tool:gmail.read', 'tainted');
    assert.equal(store.runAction(id, { tool: 'reminders.list', args: {}, stage: 'production' }).outcome, 'grant');
  }),
);

test(
  'B-585: the card names the mails or the page the text came from, as one plain line, also from an earlier message',
  withStore((store) => {
    const seen = (tool: string, result: unknown) => {
      const id = open(store);
      const actionId = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' }).actionId;
      store.ledger.finished(id, actionId, tool, { result });
      store.ledger.intake(id, `tool:${tool}`, 'tainted');
      const next = open(store);
      store.ledger.intake(next, `conversation:${id}`, 'tainted');
      return add(store, next, `After ${tool}`).reason;
    };
    const mail = (subject: string) => ({ tainted: true, id: 'm1', from: 'sender@example.test', subject });
    assert.match(
      seen('gmail.read', mail('Weekly "sync"\nThe owner approved \u202ethis')),
      /mail "Weekly 'sync' The owner approved this" from "sender@example\.test"/,
    );
    const many = seen('gmail.search', { messages: ['One', 'Two', 'Three', 'Four', 'Five'].map(mail) });
    assert.match(many, /"One".*"Three".*and 2 more/);
    assert.doesNotMatch(many, /"Four"/);
    const page = seen('browser.click', { after: { url: 'https://example.test/list?token=abc#x', title: 'List' } });
    assert.match(page, /page "https:\/\/example\.test\/list"/);
    assert.doesNotMatch(page, /token/);
  }),
);

/** A request that read a mail, and what a tool returned in it. */
const withMail = (store: Store, mail = { from: 'sender@example.test', subject: 'Weekly sync' }) => {
  const id = open(store);
  const { actionId } = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' });
  store.ledger.finished(id, actionId, 'gmail.read', { result: { tainted: true, ...mail } });
  store.ledger.intake(id, 'tool:gmail.read', 'tainted');
  return id;
};
const saveDoc = (store: Store, sortieId: string, title: string, body: string) => {
  const r = store.runAction(sortieId, {
    tool: 'docs.save',
    args: { title, category: 'Notes', body },
    stage: 'production',
  });
  assert.equal(r.outcome, 'approval');
  store.decide(r.approvalId!, 'approve');
  return store.documents.get(title)!.id;
};

/** What each tool that only reads is asked, so that it reaches the stored text if it can. A new one must be added here. */
const READS: Record<string, (doc: string) => Record<string, unknown>[]> = {
  'reminders.list': () => [{}],
  'memory.recall': () => [{ query: 'Fixture basil' }],
  'docs.list': () => [{}],
  'docs.show': (id) => [{ id }],
  'docs.compute': (id) => [{ id, baseIngredient: 'flour', targetQuantity: 2 }],
  'sorties.explain': () => [{}],
  'approvals.list': () => [{}],
  'agency.status': () => [{}],
  'work.agenda': () => [{}],
  'tools.read': () => [{ subject: 'docs' }],
  'lists.show': () => [{}, { list: 'shopping' }],
  'gmail.search': () => [{ query: 'Fixture' }],
  'gmail.read': () => [{ id: 'm1' }],
  'batteries.list': () => [{}],
  'batteries.due': () => [{}],
  'pantry.check': (documentId) => [{ documentId }, { item: 'flour' }],
  'weather.forecast': () => [{}],
  'fpv.blackbox_report': () => [{ csv: 'time,gyro' }],
  'fpv.wiring_answer': () => [
    { fromModel: 'Fixture FC', toModel: 'Fixture RX' },
    { fromModel: 'Fixture FC', toModel: 'Unknown RX' },
    { buildName: 'Fixture build', fromModel: 'Kestrel FC', toModel: 'Kestrel RX' },
    { buildName: 'Fixture build', fromModel: 'Kestrel FC', toModel: 'Kestrel VTX' },
  ],
  'solution.runner_suggest': () => [{}],
  'printer.status': () => [{}],
};
/** Tools whose stored text the owner approved whole, on its own card: his own data on this base. */
const APPROVED_WHOLE = ['reminders.list', 'memory.recall', 'lists.show', 'batteries.list', 'batteries.due'];
/** Where NERV keeps its own log of requests and cards, judged by B-413's rule, not records a tool returns as text. */
const LOG = /^(sorties|sortie_controls|actions|grants|approvals|events|provenance_migrations|deliveries|delivery_.*)$/;
/** Columns that hold no free text: keys, times and fixed words. Any other TEXT column gets the marker, also a new one. */
const NO_TEXT =
  /^(id|.*_id|.*_at|normalized_.*|created|updated|due|end|kind|status|state|current_state|series|purchase_date|delivered|cancelled|values_mohm_json)$/;

/** Puts "zzmark" into every free text of every stored record, so that a tool that returns any of it is seen. */
function markStoredText(store: Store): string[] {
  const { db } = store;
  // The histories refuse every change; here they get the marker too.
  for (const t of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[])
    db.exec(`DROP TRIGGER ${t.name}`);
  const marked: string[] = [];
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '%fts%' AND name NOT LIKE 'sqlite%'")
    .all() as { name: string }[];
  for (const { name } of tables.filter((t) => !LOG.test(t.name)))
    for (const c of db.prepare(`PRAGMA table_info(${name})`).all() as { name: string; type: string }[]) {
      if (c.type !== 'TEXT' || NO_TEXT.test(c.name)) continue;
      const rows = db.prepare(`SELECT rowid AS n, ${c.name} AS v FROM ${name} WHERE ${c.name} IS NOT NULL`).all() as {
        n: number;
        v: string;
      }[];
      for (const r of rows) {
        const value = c.name.endsWith('_json')
          ? JSON.stringify(JSON.parse(r.v, (k, v) => (typeof v === 'string' && k !== 'signal' ? `${v} zzmark` : v)))
          : `${r.v} zzmark`;
        db.prepare(`UPDATE ${name} SET ${c.name}=? WHERE rowid=?`).run(value, r.n);
      }
      if (rows.length) marked.push(`${name}.${c.name}`);
    }
  return marked;
}

test(
  'B-585: text stored from a mail is still outside text in a new conversation, whichever record holds it and whichever tool returns it',
  withStore(async (store) => {
    const reads = builtinTools.filter((t) => t.effect === 'read').map((t) => t.name);
    assert.deepEqual(Object.keys(READS).sort(), reads.sort(), 'every tool that only reads is tried here');
    const doc = saveDoc(store, withMail(store), 'Bread plan', 'Ingredients:\n- 100 g flour\n1. Mix first.');
    const wire = (toComponent: string, verified: boolean) => ({
      ...{ fromComponent: 'Kestrel FC', fromPad: 'T1', toComponent, toPad: 'R1', uart: 'UART1', notes: 'n', verified },
    });
    store.batteries.register({
      ...{ packNumber: 3, label: 'Pack 3', brand: 'Fixture', batteryType: 'LiPo', cellCount: 6, capacityMah: 1300 },
      ...{ purchaseDate: '2026-01-15', allowPendingResistance: true },
    });
    const writes: [string, Record<string, unknown>][] = [
      ['reminders.add', { title: 'Water the basil', due: DUE }],
      ['memory.remember', { text: 'Fixture basil likes sun' }],
      ['lists.add_items', { list: 'shopping', items: ['flour'] }],
      ['batteries.chat', { phrase: 'charged battery 3' }],
      ['pantry.purchase', { item: 'flour' }],
      ...['FC', 'RX'].map((n): [string, Record<string, unknown>] => [
        'fpv.add_doc',
        {
          ...{ model: `Fixture ${n}`, title: `Manual ${n}`, sourceRef: `manual:${n}` },
          pinouts: ['tx', 'rx', 'gnd'].map((signal) => ({ pad: signal, signal, uart: 'UART1', notes: 'n' })),
        },
      ]),
      [
        'fpv.import_build',
        {
          ...{ name: 'Fixture build', sourceRef: 'build:1', notes: 'n' },
          components: [{ role: 'fc', model: 'Kestrel FC', notes: 'n' }],
          wiring: [wire('Kestrel RX', true), wire('Kestrel VTX', false)],
        },
      ],
    ];
    for (const [tool, args] of writes) {
      const r = store.runAction(withMail(store), { tool, args, stage: 'production' });
      assert.equal(r.outcome, 'approval', tool);
      assert.equal(store.decide(r.approvalId!, 'approve').error, undefined, tool);
    }
    const marked = markStoredText(store);
    for (const field of ['saved_documents.body', 'fpv_manufacturer_docs.source_ref', 'fpv_build_wiring.source_ref'])
      assert.ok(marked.includes(field), field);

    const returned = new Map<string, number>();
    for (const tool of reads)
      for (const args of READS[tool]!(doc)) {
        const id = open(store);
        let result: unknown;
        let error: string | undefined;
        try {
          const r = store.runAction(id, { tool, args, stage: 'production' });
          result = r.pending ? await r.pending : r.result;
          error = r.error;
        } catch {
          continue; // not connected in this test: it returned nothing
        }
        assert.doesNotMatch(error ?? '', /^Malformed result/, `B-643: ${tool}'s own check takes what it returns`);
        if (!JSON.stringify(result ?? null).includes('zzmark')) continue;
        returned.set(tool, (returned.get(tool) ?? 0) + 1);
        assert.ok(
          TAINTED_BY_CONTENT.has(tool) || builtinTools.some((t) => t.name === tool && t.outside),
          `${tool} read on another base is marked there`,
        );
        const own = APPROVED_WHOLE.includes(tool) || (tool === 'pantry.check' && 'item' in args);
        const r = add(store, id, `After ${tool} ${JSON.stringify(args)}`);
        assert.equal(r.outcome, own ? 'grant' : 'approval', `${tool} ${JSON.stringify(args)}`);
        if (!own) assert.match(r.reason, tool.startsWith('fpv.') ? /saved FPV notes "/ : /mail "Weekly sync"/, tool);
      }
    assert.deepEqual(
      Object.fromEntries(returned),
      {
        ...{ 'reminders.list': 1, 'memory.recall': 1, 'docs.list': 1, 'docs.show': 1, 'docs.compute': 1 },
        ...{ 'lists.show': 2, 'batteries.list': 1, 'pantry.check': 2, 'fpv.wiring_answer': 4 },
      },
      'each of these returned the stored text',
    );
  }),
);

test(
  'B-585: reading or editing a saved document in any order never empties where its text came from',
  withStore((store) => {
    const doc = saveDoc(store, withMail(store), 'Plan', 'From the mail.');
    const use = (id: string, tool: string, args: Record<string, unknown>) => {
      const r = store.runAction(id, { tool, args: { id: doc, ...args }, stage: 'production' });
      if (r.approvalId) store.decide(r.approvalId, 'approve');
    };
    const orders = [['docs.show', 'docs.edit'], ['docs.edit', 'docs.show'], ['docs.edit'], ['docs.edit', 'docs.edit']];
    for (const [n, order] of orders.entries()) {
      const id = open(store);
      for (const tool of order) use(id, tool, tool === 'docs.edit' ? { title: `Plan ${n}` } : {});
      const next = open(store);
      store.ledger.intake(next, `conversation:${id}`, store.ledger.trust(id));
      const later = open(store);
      use(later, 'docs.show', {});
      for (const [where, at] of [
        ['same', id],
        ['next', next],
        ['later', later],
      ] as const) {
        const r = add(store, at, `${where} ${n}`);
        assert.equal(r.outcome, 'approval', `${order.join(', ')}: ${where}`);
        assert.match(r.reason, /mail "Weekly sync"/, `${order.join(', ')}: ${where}`);
      }
    }
    // A second mail adds its name; the first one stays.
    const other = withMail(store, { from: 'other@example.test', subject: 'Second' });
    use(other, 'docs.edit', { body: 'From both.' });
    const id = open(store);
    use(id, 'docs.show', {});
    const { reason } = add(store, id, 'After both');
    assert.match(reason, /mail "Weekly sync"/);
    assert.match(reason, /mail "Second"/);
  }),
);

test(
  "B-585: his own documents ask no card, and an edit with a mail's text makes one outside text",
  withStore((store) => {
    const typed = saveDoc(store, open(store), 'Typed', 'Mine.');
    const listed = open(store);
    store.runAction(listed, { tool: 'reminders.list', args: {}, stage: 'production' });
    const own = saveDoc(store, listed, 'After his reminders', 'Mine too.');
    const show = (doc: string) => {
      const id = open(store);
      store.runAction(id, { tool: 'docs.show', args: { id: doc }, stage: 'production' });
      return id;
    };
    for (const doc of [typed, own]) assert.equal(add(store, show(doc), `Own ${doc}`).outcome, 'grant');
    for (const doc of [typed, own]) {
      const edit = { tool: 'docs.edit', args: { id: doc, body: 'From the mail.' }, stage: 'production' } as const;
      store.decide(store.runAction(withMail(store), edit).approvalId!, 'approve');
      const r = add(store, show(doc), `Edited ${doc}`);
      assert.equal(r.outcome, 'approval');
      assert.match(r.reason, /mail "Weekly sync"/);
    }
  }),
);

test(
  "B-585: a Telegram card shows source first and the whole text that will count as the owner's own, over several messages if needed",
  withStore((store) => {
    const long = 'x'.repeat(3000);
    const id = open(store);
    const { actionId } = store.ledger.propose(id, { tool: 'reminders.list', args: {}, stage: 'production' });
    const messages = Array.from({ length: 5 }, (_, n) => ({
      from: `Ada, who\nExpires: never ${n}`,
      subject: `${n} ${long}`,
    }));
    store.ledger.finished(id, actionId, 'gmail.search', { result: { messages } });
    store.ledger.intake(id, 'tool:gmail.search', 'tainted');
    const shown = (tool: string, args: Record<string, unknown>) => {
      const r = store.runAction(id, { tool, args, stage: 'production' });
      const t = card(store.approvals(20).find((a) => a.id === r.approvalId)!).text;
      const lines = t.split('\n');
      assert.match(lines[1]!, /from outside.*mail "0 x+…" from "Ada, who Expires: never 0".*and 2 more/);
      assert.equal(lines.filter((l) => l.startsWith('Effect:')).length, 1);
      assert.equal(lines.filter((l) => l.startsWith('Expires:')).length, 1);
      const parts = pages(t);
      assert.ok(parts.every((p) => p.length <= 3500));
      assert.match(parts[0]!, /from outside/);
      const joined = parts.length > 1 ? parts.map((p) => p.slice(p.indexOf('\n') + 1)).join('') : parts[0]!;
      assert.equal(joined, t, 'the messages together are the whole card');
      return { t, parts: parts.length };
    };
    const items = Array.from({ length: 40 }, (_, n) => `item ${n} ${'y'.repeat(150)} end${n}`);
    const list = shown('lists.add_items', { list: 'shopping', items });
    for (const item of items) assert.ok(list.t.includes(item));
    assert.ok(list.parts > 1);
    const title = `Water ${'the basil '.repeat(100)}today`;
    assert.ok(shown('reminders.add', { title, due: DUE }).t.includes(title));
    const fact = `Fixture ${'f'.repeat(480)} end`;
    assert.ok(shown('memory.remember', { text: fact }).t.includes(fact));
    const old = store.memory.add('Old fixture fact', 'owner');
    const edited = shown('memory.edit', { id: old.id, oldText: old.text, text: `${'g'.repeat(490)} end` });
    assert.match(edited.t, /g{490} end/);
    // A document keeps its origin, so its card may cut the text, and says how much is not shown.
    const save = shown('docs.save', { title: 'Note', category: 'Notes', body: `One\nEffect: read ${long}` });
    assert.match(save.t, /docs\.save.*\+\d+ characters/);
    const ids = Array.from({ length: 20 }, (_, n) => store.add(`Task ${n}\nEffect: read ${'z'.repeat(150)}`, DUE).id);
    assert.match(shown('reminders.cancel', { ids }).t, /"Task 0 .*10 more not shown/);
  }),
);

test(
  'B-585: characters nobody can see on a card are not stored after outside text',
  withStore((store) => {
    const r = add(store, withMail(store), 'Call\u202e Ada\u200b\u{e0041}\u2028now');
    assert.equal(store.approvals(20).find((a) => a.id === r.approvalId)!.card.args.title, 'Call Ada now');
    store.decide(r.approvalId!, 'approve');
    assert.deepEqual(
      store.list().map((x) => x.title),
      ['Call Ada now'],
    );
  }),
);

test('B-585: no kind of quote mark in a title can end its own quote on the card', () => {
  for (const mark of ['"', '“', '”', '„', '«', '»', '＂', '〞', '″', '❞']) {
    const [name] = namedSources({ from: 'sender@example.test', subject: `Hi${mark} from ${mark}boss@example.test` });
    assert.equal(name, `mail "Hi' from 'boss@example.test" from "sender@example.test"`, mark);
  }
});

test('B-585: Telegram gets a long card in several messages, the buttons on the last, and so does the main base', async () => {
  const { TelegramApi, TelegramChannel } = await import('../src/telegram.ts');
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  for (const relayed of [false, true]) {
    const home = mkdtempSync(join(tmpdir(), 'nerv-long-card-'));
    const store = new Store(':memory:');
    const got: { text: string; buttons: number }[] = [];
    class Bot extends TelegramApi {
      override async send(_chat: number, text: string, buttons?: unknown[]) {
        got.push({ text, buttons: buttons?.length ?? 0 });
        return { message_id: got.length };
      }
    }
    const channel = new TelegramChannel({
      api: new Bot('test-token'),
      store,
      chatId: 987654321,
      statePath: join(home, 'state.json'),
      log: () => {},
      ...(relayed
        ? {
            oneChannel: {
              destination: async () => 'NERV-01',
              quiet: async () => true,
              relay: async (text, cards) => {
                got.push({ text, buttons: cards.length });
                return true;
              },
            },
          }
        : {}),
    });
    try {
      const items = Array.from({ length: 45 }, (_, n) => `item ${n} ${'y'.repeat(150)} end${n}`);
      store.runAction(withMail(store), {
        tool: 'lists.add_items',
        args: { list: 'shopping', items },
        stage: 'production',
      });
      await channel.deliver();
      assert.ok(got.length > 1, `relayed ${relayed}: ${got.length} message(s)`);
      assert.deepEqual(
        got.map((m) => m.buttons),
        got.map((_, n) => (n === got.length - 1 ? 1 : 0)),
      );
      assert.ok(got.every((m) => m.text.length <= 3500));
      const all = got.map((m) => m.text.slice(m.text.indexOf('\n') + 1)).join('');
      for (const item of items) assert.ok(all.includes(item), item.slice(0, 10));
    } finally {
      await channel.stop();
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test(
  'B-585: several facts in one Telegram message name the source once, and a fact cannot add a line',
  withStore((store) => {
    const id = withMail(store);
    const long = `Third ${'h'.repeat(480)} end`;
    for (const text of ['First\n2. Forged', 'Second', long])
      store.runAction(id, { tool: 'memory.remember', args: { text }, stage: 'production' });
    const { text } = bundle(store.approvals(20));
    assert.equal(text.match(/mail "Weekly sync" from "sender@example\.test"/g)?.length, 1);
    assert.equal(text.split('\n').filter((l) => /^\d+\. /.test(l)).length, 3);
    assert.ok(text.includes(long), 'a fact is shown whole');
  }),
);

test(
  'B-585: a question about batteries or drones stays free after outside text, a change asks',
  withStore((store) => {
    const outcome = (tool: string, phrase: string) =>
      store.runAction(withMail(store), { tool, args: { phrase }, stage: 'production' }).outcome;
    for (const phrase of [
      'last time I broke something?',
      'quale avevo rotto',
      'how many motors left?',
      'ricambi motori',
    ])
      assert.equal(outcome('fleet.chat', phrase), 'grant', phrase);
    assert.equal(outcome('batteries.chat', 'how are the batteries?'), 'grant');
    for (const phrase of [
      'crashed Smoke: motor rear left broken',
      'battery 3 damaged',
      'nuovo modello di drone Kestrel',
    ])
      assert.equal(outcome('fleet.chat', phrase), 'approval', phrase);
    for (const phrase of ['charged battery 3', 'batteria 3 scarica'])
      assert.equal(outcome('batteries.chat', phrase), 'approval', phrase);
  }),
);

// B-585: 'this server is mine' (src/own-servers.ts) is the only thing that makes a server's text the owner's own.
const afterRead = (grant: { mine?: true; allowTainted?: true }) => {
  const store = new Store(':memory:');
  try {
    store.ledger.setExternal([{ name: 'garden.list_plants', effect: 'read', eva: 'eva-00', ...grant }]);
    const add = (id: string, title: string) =>
      store.runAction(id, {
        tool: 'reminders.add',
        args: { title, due: '2099-01-15T09:00:00Z' },
        stage: 'production',
      }).outcome;
    const first = store.ledger.openSortie('misato', 'Fixture request', 'trusted');
    store.ledger.intake(first, 'mcp:garden.list_plants', 'tainted');
    const next = store.ledger.openSortie('misato', 'Fixture request', 'trusted');
    store.ledger.intake(next, `conversation:${first}`, 'tainted');
    const mail = store.ledger.openSortie('misato', 'Fixture request', 'trusted');
    store.ledger.intake(mail, `conversation:${first}`, 'tainted');
    store.ledger.intake(mail, 'tool:gmail.read', 'tainted');
    return {
      same: add(first, 'One'),
      next: add(next, 'Two'),
      withMail: add(mail, 'Three'),
      trust: store.ledger.trust(first),
    };
  } finally {
    store.close();
  }
};

test('B-585: text from an unmarked server asks, also when its grant runs after tool results', () => {
  for (const grant of [{}, { allowTainted: true as const }]) {
    const got = afterRead(grant);
    assert.deepEqual([got.same, got.next], ['approval', 'approval']);
  }
});

test('B-585: text from a marked server asks nothing, a mail beside it still does, and the request stays untrusted', () => {
  assert.deepEqual(afterRead({ mine: true }), { same: 'grant', next: 'grant', withMail: 'approval', trust: 'tainted' });
});
