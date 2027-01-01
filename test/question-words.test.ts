// F-256-T74: a question to the owner is one question, in words the owner knows. Invented names and numbers only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { firstQuestion, questionRefusal } from '../src/question-words.ts';
import { Runtime } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const refused = (texts: string[], why: RegExp) => {
  for (const text of texts) assert.match(questionRefusal(text) ?? 'not refused', why, text);
};

test('F-256-T74: a name of the code is refused', () => {
  refused(
    [
      'May src/lamp-store.ts go?',
      'Should lampStore keep the old lamps?',
      'Should LampStoreReader keep the old lamps?',
      'Is lamp_limit too low?',
      'May `lamps` be emptied?',
      'May readLamps() run at night?',
      'Shall it run with --all-lamps?',
      'Posso togliere lamp-store.mjs?',
    ],
    /name of the code/,
  );
});

test('F-256-T74: a number of a record without its words is refused', () => {
  refused(
    ['May F-901 be closed?', 'Is B-902-T03 still wanted?', 'May #4012 land?', 'Chiudo F-901 o la tengo?'],
    /number .* without its words/,
  );
});

test('F-256-T74: more than one question at once is refused', () => {
  refused(
    [
      'Which lamp? And for how long?',
      'Is it blue?Is it red?',
      'Which lamp should go on and when should it go off?',
      'Quale lampada accendo e quando la spengo?',
      'Quale lampada accendo, e a che ora?',
    ],
    /more than one question/,
  );
});

test('B-497-T12: the first of several questions stands alone, and passes the same look', () => {
  for (const [several, first] of [
    ['Which lamp? And for how long?', 'Which lamp?'],
    ['There are two lamps. Is it blue?Is it red?', 'There are two lamps. Is it blue?'],
    ['Which lamp should go on and when should it go off?', 'Which lamp should go on?'],
    ['Quale lampada accendo, e a che ora?', 'Quale lampada accendo?'],
  ] as const) {
    assert.equal(firstQuestion(several), first);
    assert.equal(questionRefusal(first), null);
  }
  assert.equal(
    firstQuestion('May readLamps() run? And when?'),
    null,
    'a first part the owner cannot follow is not asked',
  );
  assert.equal(
    firstQuestion('Is it "on? off?" or not? And why?'),
    'Is it "on? off?" or not?',
    'quoted marks end nothing',
  );
});

test('F-256-T74: a good question passes', () => {
  for (const text of [
    'May it cost 5 dollars a month?',
    'Which file?',
    'Which lamp, the blue one or the red one?',
    'May F-901 (the lamps of the hall) be closed?',
    'May #4012, "Lamps go off at night", land?',
    'Posso chiudere F-901 «le luci del corridoio»?',
    'Did you mean "Who is there?" or another title?',
    'Do you want the page https://example.com/lamp_list?id=3 kept?',
    'Is the iPhone or the MacBook signed in to GitHub?',
    'Which token? Not ghp_inventedINVENTED0123456789ABCD, I hope.',
    'Really??',
  ])
    assert.equal(questionRefusal(text), null, text);
});

test('F-256-T74: a name or a number that the owner used is one the owner knows', () => {
  assert.equal(questionRefusal('Is lamp_limit of F-901 too low?', 'Look at Lamp_Limit in f-901'), null);
  assert.match(questionRefusal('Is lamp_limit of F-901 too low?', 'Look at lamp_limit')!, /F-901/);
  assert.match(questionRefusal('May F-90 or F-901 go?', 'Look at F-9012')!, /F-901/);
});

test('F-256-T74: a job that asks the owner so is refused with the reason, and may ask again', () => {
  const store = new Store(':memory:');
  try {
    const step = 'alpha:K-001-T01';
    const queues = store.queues();
    queues.freeze(1, [step]);
    const ask = (question: string) =>
      queues.progress(1, step, { state: 'skipped', note: `outcome: owner | matter: risk | question: ${question}` });
    assert.throws(() => ask('May lampStore go?'), /name of the code/);
    assert.throws(() => ask('May it go? And when?'), /more than one question/);
    assert.equal(queues.current(1)!.steps[0]!.state, 'open');
    assert.equal(ask('May the old lamps go?').steps[0]!.state, 'skipped');
  } finally {
    store.close();
  }
});

test('F-256-T74: Misato asks again in words the owner knows', { timeout: 30_000 }, async () => {
  const script = ['{"ask":"Is lamp_limit too low?"}', '{"ask":"May more lamps be on at once?"}'];
  const prompts: string[] = [];
  const model = createServer((req, res) => {
    let body = '';
    req
      .on('data', (c) => (body += c))
      .on('end', () => {
        prompts.push(body);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: script.shift() ?? '{}' }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-question-words-'));
  const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: 'test' } } }));
  const runtime = new Runtime(join(home, 'db'), undefined, home);
  try {
    await runtime.ready();
    const reply = await runtime.chat('Too few lamps are on', 'dashboard');
    assert.equal(reply.question?.text, 'May more lamps be on at once?');
    assert.match(prompts.at(-1)!, /name of the code/);
  } finally {
    await runtime.close();
    model.closeAllConnections();
    await new Promise((done) => model.close(done));
    rmSync(home, { recursive: true, force: true });
  }
});
