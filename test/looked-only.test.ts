// B-497-T12: what only looked is never told as done. Invented requests only.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Runtime } from '../src/runtime.ts';

const LIST = '{"action":{"tool":"reminders.list","args":{}}}';
const ADD = '{"action":{"tool":"reminders.add","args":{"title":"Stretch","due":"2031-01-01T09:00:00Z"}}}';

/** A base whose model says the script, then only words that are no plan; `asked` counts its rounds. */
async function base(script: string[], work: (runtime: Runtime, asked: () => number) => Promise<void>) {
  let rounds = 0;
  const model = createServer((req, res) => {
    req.resume().on('end', () => {
      rounds++;
      const message = { content: script.shift() ?? 'not a plan' };
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message, finish_reason: 'stop' }] }));
    });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-looked-only-'));
  const baseUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
  writeFileSync(join(home, 'config.json'), JSON.stringify({ models: { local: { baseUrl, model: 'test' } } }));
  const runtime = new Runtime(join(home, 'db'), undefined, home);
  try {
    await runtime.ready();
    await work(runtime, () => rounds);
  } finally {
    await runtime.close();
    model.closeAllConnections();
    await new Promise((done) => model.close(done));
    rmSync(home, { recursive: true, force: true });
  }
}

test('B-497-T12: at the step limit what changed something is done, the looks beside it are not named', async () => {
  await base([LIST, ADD], async (runtime) => {
    const chat = await runtime.chat('Remind me to stretch');
    assert.equal(chat.reply, 'Done: reminders.add (“Stretch”).');
    assert.equal((await runtime.events(chat.sortieId)).at(-1)!.kind, 'sortie.done');
  });
});

test('B-497-T12: a change that is asked again ends the request without naming the looks before it', async () => {
  await base([LIST, ADD, ADD], async (runtime) => {
    assert.equal((await runtime.chat('Remind me to stretch')).reply, 'Done: reminders.add (“Stretch”).');
    assert.equal((await runtime.list()).length, 1);
  });
});

test('B-497-T12: at the step limit a look alone is no "Done", and the request ends as failed', async () => {
  await base([LIST], async (runtime) => {
    const chat = await runtime.chat('Remind me to stretch');
    assert.equal(
      chat.reply,
      'I did not manage it: I only looked (reminders.list) and changed nothing. Try asking me in other words.',
    );
    assert.equal((await runtime.events(chat.sortieId)).at(-1)!.kind, 'sortie.failed');
  });
});

test('B-497-T12: a question refused twice for being several is asked with its first part alone', async () => {
  const TWO = '{"ask":"Which lamps should I check? And at what time?"}';
  await base([TWO, TWO], async (runtime, asked) => {
    const chat = await runtime.chat('check the lamps every day');
    assert.equal(chat.question?.text, 'Which lamps should I check?');
    assert.equal(asked(), 2, 'the first refusal goes back to her, as before');
  });
});
