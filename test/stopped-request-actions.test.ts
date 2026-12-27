// F-130-T51: what a request had done before it was stopped stays in the next question's context, as the tool, the kind
// and the ID of what it made: none of the owner's words, which were wrong or taken back. Invented data only.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { fillLcl } from '../src/misato.ts';
import { STOPPED } from '../src/stopped-request.ts';
import { Store } from '../src/store.ts';

const DUE = '2030-01-01T10:00:00.000Z';

function bench(t: TestContext) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const ask = (text: string) => {
    const id = store.ledger.openSortie('misato', text, 'trusted');
    store.ledger.note(id, 'misato.request', { text, about: 'an invented page', conversation: 'cli' });
    return id;
  };
  return {
    store,
    ask,
    answered: (text: string) => {
      const id = ask(text);
      store.ledger.reply(id, `Reply to ${text}.`);
      return id;
    },
    run: (id: string, tool: string, args: Record<string, unknown>) => {
      const out = store.runAction(id, { tool, args, stage: 'production' });
      assert.equal(out.outcome, 'grant');
      return out.result as Record<string, unknown>;
    },
    /** An action recorded as done by `tool`, whatever this process knows of it. */
    done: (id: string, tool: string, result: unknown) => {
      const action = `${tool}-${id}`;
      store.db
        .prepare("INSERT INTO actions(id,sortie_id,tool,args,ballot,created) VALUES(?,?,?,'{}','{}',?)")
        .run(action, id, tool, new Date().toISOString());
      store.ledger.finished(id, action, tool, { result });
    },
    context: () => store.ledger.conversation('cli'),
  };
}

test('F-130-T51: the next question knows the ID of what a stopped request added, and none of its words', (t) => {
  const b = bench(t);
  const id = b.ask('misheard words');
  const { id: made } = b.run(id, 'reminders.add', { title: 'Misheard plants', due: DUE });
  b.run(id, 'reminders.list', {});
  b.store.spear(id, 'dashboard');
  const turns = b.context();
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0]!.actions, [`In a request the owner stopped: reminders.add → reminder ${String(made)}`]);
  assert.doesNotMatch(JSON.stringify(turns), /misheard|plants|invented page/i);
  assert.equal(turns[0]!.request, STOPPED);
  assert.deepEqual(b.store.ledger.exchangesBetween('2000-01-01', '2100-01-01'), []);
});

test('F-130-T51: stopped requests take no place of an answered one', (t) => {
  const b = bench(t);
  for (const text of ['one', 'two', 'three']) b.answered(text);
  const made: string[] = [];
  for (const n of [1, 2, 3, 4]) {
    const id = b.ask(`misheard ${n}`);
    made.push(String(b.run(id, 'reminders.add', { title: `Misheard ${n}`, due: DUE.replace('01T', `0${n}T`) }).id));
    b.store.spear(id, 'panel');
  }
  const turns = b.context();
  assert.deepEqual(
    turns.map((x) => x.request),
    ['one', 'two', 'three'],
  );
  assert.equal(turns[2]!.reply, 'Reply to three.');
  assert.deepEqual(
    turns[2]!.actions?.map((a) => a.split(' ').at(-1)),
    made.slice(-3),
    'the last three, the newest at the end',
  );
  assert.equal(turns[1]!.actions, undefined);
  b.answered('four');
  assert.deepEqual(
    b.context().map((x) => [x.request, x.actions?.length ?? 0]),
    [
      ['two', 0],
      ['three', 3],
      ['four', 0],
    ],
  );
});

test('F-130-T51: only what changed something is said to have run', (t) => {
  const b = bench(t);
  const first = b.answered('one');
  b.run(first, 'reminders.add', { title: 'Water the plants', due: DUE });
  const id = b.ask('misheard');
  b.run(id, 'reminders.add', { title: 'Water the plants', due: DUE });
  b.done(id, 'reminders.cancel', { cancelled: [], ids: ['rem-none'] });
  b.done(id, 'fleet.chat', { handled: true, reply: 'Battery #7 not found.' });
  b.done(id, 'fleet.print', { handled: true, sliced: false, reply: 'An invented reason.' });
  b.done(id, 'coding.stop_job', { jobId: 'job-1', stopping: [] });
  b.done(id, 'batteries.chat', { status: 'not_found', message: 'an invented text' });
  b.done(id, 'memory.forget', { forgotten: false });
  b.done(id, 'lists.add_items', { list: { id: 'lst_1' }, added: [], duplicates: ['Misheard'] });
  b.store.spear(id, 'panel');
  assert.equal(b.context()[0]!.actions?.length, 1, 'its own action only');
});

test('F-130-T51: a tool NERV does not know now is left out, and a known outside one gives no word of its result', (t) => {
  const b = bench(t);
  const id = b.ask('misheard');
  b.done(id, 'notes.search', { text: 'an outside text' });
  b.done(id, 'notes.write', { text: 'an outside text' });
  b.store.spear(id, 'panel');
  assert.deepEqual(b.context(), [], 'as after a restart: no outside tool is known yet');
  b.store.ledger.setExternal([
    { name: 'notes.search', effect: 'read' },
    { name: 'notes.write', effect: 'write-external' },
  ]);
  assert.deepEqual(b.context()[0]!.actions, ['In a request the owner stopped: notes.write → ran, no ID known']);
});

test('F-130-T51: an ID that is not one is not passed on', (t) => {
  const b = bench(t);
  const id = b.ask('misheard');
  b.done(id, 'docs.save', { id: 'some misheard words', title: 'Misheard' });
  b.store.spear(id, 'panel');
  assert.deepEqual(b.context()[0]!.actions, ['In a request the owner stopped: docs.save → ran, no ID known']);
});

test('F-130-T51: Misato reads it also after an answered request with ten actions, and still some of those', (t) => {
  const b = bench(t);
  const add = (id: string, day: number) =>
    String(
      b.run(id, 'reminders.add', {
        title: `Invented ${day}`,
        due: DUE.replace('-01T', `-${String(day).padStart(2, '0')}T`),
      }).id,
    );
  const answered = b.answered('ten reminders');
  for (let day = 1; day <= 10; day++) add(answered, day);
  const id = b.ask('misheard');
  const made = [11, 12, 13, 14, 15, 16, 17].map((day) => add(id, day));
  b.store.spear(id, 'panel');
  const read = fillLcl([], b.context(), 'local').earlier[0]!.actions!;
  assert.equal(read.length, 10);
  assert.deepEqual(
    read.slice(0, 5),
    made.slice(-5).map((x) => `Later, in a request the owner stopped: reminders.add → reminder ${x}`),
  );
  assert.match(read[5]!, /^reminders\.add → .*Invented 1"/);
});

test('F-130-T51: the oldest exchange carries five at most, from before and after it together, the newest', (t) => {
  const b = bench(t);
  const stopped = (days: number[]) => {
    const id = b.ask('misheard');
    const made = days.map((day) =>
      String(b.run(id, 'reminders.add', { title: `Misheard ${day}`, due: DUE.replace('-01T', `-0${day}T`) }).id),
    );
    b.store.spear(id, 'panel');
    return made;
  };
  const before = stopped([1, 2, 3, 4]);
  b.answered('one');
  const after = stopped([5, 6, 7]);
  assert.deepEqual(b.context()[0]!.actions, [
    ...before.slice(-2).map((x) => `In a request the owner stopped: reminders.add → reminder ${x}`),
    ...after.map((x) => `Later, in a request the owner stopped: reminders.add → reminder ${x}`),
  ]);
});
