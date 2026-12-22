import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { PROCESS_GONE, RpcFault } from '../src/rpc.ts';
import { Runtime } from '../src/runtime.ts';
import { closeServer, removeDir, scope } from './fixtures/teardown.ts';

// B-542-T01: a gate call whose answer never came was told to the planner as "malformed", though the action may have
// run, so the planner could do it a second time.
type Call = (method: string, ...rest: unknown[]) => Promise<unknown>;

/** The nervous process, whose next send a test can fail. */
interface Child {
  pid: number;
  send(message: unknown, sent: (error: Error | null) => void): boolean;
}
/** A Runtime whose planner answers from `script`; `prompts` holds what the planner was told at each step. */
async function setup(script: object[]) {
  const own = scope('gate-unknown-outcome');
  const prompts: string[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const { messages } = JSON.parse(raw) as { messages: { content: string }[] };
        const casper = messages[0]!.content.startsWith('You are Casper');
        if (!casper) prompts.push(messages.at(-1)!.content);
        const content = casper
          ? { vote: 'approve', reason: 'Matches.', confidence: 0.9 }
          : (script.shift() ?? { reply: 'Fixture done.' });
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: 'stop' }] }),
        );
      });
  });
  own.add(server, closeServer);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const home = own.add(mkdtempSync(join(tmpdir(), 'nerv-gate-unknown-')), removeDir);
  const local = {
    baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`,
    model: 'fixture-default',
  };
  writeFileSync(join(home, 'config.json'), JSON.stringify({ timeZone: 'UTC', models: { local } }));
  const runtime = own.add(new Runtime(join(home, 'nerv.sqlite'), undefined, home), (r) => r.close());
  await runtime.ready();
  const nervous = runtime.nervous as unknown as { child: Child; call: Call };
  const real = nervous.call.bind(nervous) as Call;
  return {
    home,
    runtime,
    prompts,
    nervous,
    /** The first call of `method` goes through `instead`, which gets the real call. */
    first(method: string, instead: (run: () => Promise<unknown>) => Promise<unknown>) {
      let used = false;
      nervous.call = (name, ...rest) => {
        const run = () => real(name, ...rest);
        if (used || name !== method) return run();
        used = true;
        return instead(run);
      };
    },
    close: () => own.close(),
  };
}

const add = (title: string) => ({ action: { tool: 'reminders.add', args: { title, due: '2030-01-15T09:00:00Z' } } });
const EN = 'Remind me to renew the car insurance on 15 January 2030 at 9';
const IT = "Ricordami di rinnovare l'assicurazione auto il 15 gennaio 2030 alle 9";
/** The action runs, and its answer never reaches the coordinator. */
const lost = (error: Error) => async (run: () => Promise<unknown>) => {
  await run();
  throw error;
};
const timeout = () => new RpcFault(-32001, 'nervous actions.act timed out after 5000 ms; outcome may be unknown.');
const titles = async (r: Runtime) => (await r.list()).map((x) => x.title);

test(
  'B-542: a nervous process that stalls past the gate timeout: the planner is told the action may have run, and it runs once',
  { skip: process.platform === 'win32' ? 'needs SIGSTOP' : false },
  async () => {
    const t = await setup([add('Renew the car insurance'), add('Renew car insurance')]);
    try {
      t.first('actions.act', (run) => {
        const answer = run();
        process.kill(t.nervous.child.pid, 'SIGSTOP');
        setTimeout(() => process.kill(t.nervous.child.pid, 'SIGCONT'), 5300);
        return answer;
      });
      const out = await t.runtime.chat(EN);
      assert.deepEqual(await titles(t.runtime), ['Renew the car insurance']);
      assert.equal(out.steps[0]?.outcome, 'invalid');
      assert.match(out.steps[0]?.reason ?? '', /may have run/);
      assert.match(t.prompts[1] ?? '', /may have run/);
      assert.doesNotMatch(t.prompts[1] ?? '', /malformed/);
      assert.match(out.reply ?? '', /^I do not know whether reminders\.add .*Renew the car insurance.* was done/);
    } finally {
      await t.close();
    }
  },
);

for (const [why, error] of [
  ['its answer timed out', timeout()],
  ['its answer was too large', new RpcFault(-32005, 'Child response exceeds IPC bound.')],
  ['the process ended before it answered', new RpcFault(PROCESS_GONE, 'nervous stopped.')],
] as const)
  test(`B-542: ${why}: a repeat in other words does not run, and the owner reads why (it)`, async () => {
    const t = await setup([add("Rinnovare l'assicurazione auto"), add('Rinnovare assicurazione auto')]);
    try {
      t.first('actions.act', lost(error));
      const out = await t.runtime.chat(IT);
      assert.deepEqual(await titles(t.runtime), ["Rinnovare l'assicurazione auto"]);
      assert.match(out.steps[0]?.reason ?? '', /may have run/);
      assert.match(out.reply ?? '', /^Non so se reminders\.add .* è andata a buon fine/);
    } finally {
      await t.close();
    }
  });

test('B-542: an owner card whose answer was lost is never asked a second time', async () => {
  const remember = (text: string) => ({ action: { tool: 'memory.remember', args: { text } } });
  const t = await setup([remember('The owner drinks green tea'), remember('Green tea is what the owner drinks')]);
  try {
    t.first('actions.act', lost(timeout()));
    const out = await t.runtime.chat('Remember that I drink green tea');
    assert.equal((await t.runtime.approvals()).length, 1);
    assert.match(out.reply ?? '', /^I do not know whether memory\.remember/);
  } finally {
    await t.close();
  }
});

test('B-542: a gate that failed before the action was sent says that nothing ran, and the planner may propose it again', async () => {
  const t = await setup([add('Renew the car insurance'), add('Renew the car insurance'), { reply: 'Reminder set.' }]);
  try {
    t.first('actions.preview', async () => {
      throw new RpcFault(-32001, 'nervous actions.preview timed out after 5000 ms; outcome may be unknown.');
    });
    const out = await t.runtime.chat(EN);
    assert.match(out.steps[0]?.reason ?? '', /was not started/);
    assert.equal(out.steps[1]?.outcome, 'grant');
    assert.deepEqual(await titles(t.runtime), ['Renew the car insurance']);
    assert.equal(out.reply, 'Reminder set.');
  } finally {
    await t.close();
  }
});

test('B-542: a process that is gone before the action was sent also says that nothing ran', async () => {
  const t = await setup([add('Renew the car insurance'), { reply: 'The gate is down.' }]);
  try {
    t.first('actions.preview', async () => {
      throw new RpcFault(PROCESS_GONE, 'nervous stopped.');
    });
    const out = await t.runtime.chat(EN);
    assert.match(out.steps[0]?.reason ?? '', /was not started/);
    assert.deepEqual(await titles(t.runtime), []);
  } finally {
    await t.close();
  }
});

test('B-542-T03: the action ran and its result could not be recorded: it may have run, and it runs once', async () => {
  const t = await setup([add('Renew the car insurance'), add('Renew car insurance')]);
  try {
    // The nervous process itself fails, after the reminder is written: the ledger refuses the action's result.
    const db = new DatabaseSync(join(t.home, 'nerv.sqlite'));
    db.exec(
      "CREATE TRIGGER full BEFORE INSERT ON events WHEN NEW.kind='action.done' BEGIN SELECT RAISE(ABORT,'disk full'); END",
    );
    db.close();
    const out = await t.runtime.chat(EN);
    assert.deepEqual(await titles(t.runtime), ['Renew the car insurance']);
    assert.match(out.steps[0]?.reason ?? '', /may have run/);
    assert.doesNotMatch(JSON.stringify(out), /malformed|disk full/);
    assert.match(out.reply ?? '', /^I do not know whether reminders\.add/);
  } finally {
    await t.close();
  }
});

for (const method of ['actions.preview', 'actions.act'])
  test(`B-542-T03: a send that fails (write EPIPE) at ${method}: nothing ran, and the planner may propose it again`, async () => {
    const t = await setup([add('Renew the car insurance'), add('Renew the car insurance'), { reply: 'Reminder set.' }]);
    try {
      const child = t.nervous.child;
      t.first(method, (run) => {
        const send = child.send;
        child.send = (_message, sent) => {
          child.send = send;
          setImmediate(() => sent(new Error('write EPIPE')));
          return false;
        };
        return run();
      });
      const out = await t.runtime.chat(EN);
      assert.match(out.steps[0]?.reason ?? '', /was not started/);
      assert.deepEqual(await titles(t.runtime), ['Renew the car insurance']);
      assert.equal(out.reply, 'Reminder set.');
    } finally {
      await t.close();
    }
  });

test('B-542: a read whose answer was lost may be read again', async () => {
  const list = { action: { tool: 'reminders.list', args: {} } };
  const t = await setup([list, list, { reply: 'You have no reminders.' }]);
  try {
    t.first('actions.act', lost(timeout()));
    const out = await t.runtime.chat('Which reminders do I have?');
    assert.deepEqual(
      out.steps.map((s) => s.outcome),
      ['invalid', 'grant'],
    );
    assert.doesNotMatch(out.steps[0]?.reason ?? '', /malformed/);
    assert.equal(out.reply, 'You have no reminders.');
  } finally {
    await t.close();
  }
});

for (const [language, request, title, claimed, line] of [
  [
    'en',
    EN,
    'Renew the car insurance',
    'Done, the reminder is set.',
    /^I do not know whether reminders\.add .* was done/,
  ],
  [
    'it',
    IT,
    "Rinnovare l'assicurazione auto",
    'Fatto, il promemoria è impostato.',
    /^Non so se reminders\.add .* è andata a buon fine/,
  ],
] as const)
  test(`B-542: the model says it is done after a lost answer: the owner first reads that NERV does not know (${language})`, async () => {
    const t = await setup([add(title), { reply: claimed }]);
    try {
      t.first('actions.act', lost(timeout()));
      const out = await t.runtime.chat(request);
      assert.match(out.reply ?? '', line);
      assert.ok(out.reply?.endsWith(claimed), out.reply);
    } finally {
      await t.close();
    }
  });

test('B-542: the unknown outcome is said once when the reply already says it', async () => {
  const t = await setup([add('Renew the car insurance'), add('Renew car insurance')]);
  try {
    t.first('actions.act', lost(timeout()));
    const out = await t.runtime.chat(EN);
    assert.equal(out.reply?.match(/I do not know whether/g)?.length, 1);
  } finally {
    await t.close();
  }
});

test('B-542: at the step limit the reply also names the action nobody knows about', async () => {
  const list = (n: number) => ({ action: { tool: 'reminders.list', args: { n } } });
  const t = await setup([add('Renew the car insurance'), ...Array.from({ length: 12 }, (_, n) => list(n))]);
  try {
    t.first('actions.act', lost(timeout()));
    const out = await t.runtime.chat(EN);
    assert.match(out.reply ?? '', /I do not know whether reminders\.add/);
  } finally {
    await t.close();
  }
});

test('B-542: an action the gate refuses as malformed still says so', async () => {
  const t = await setup([{ action: { tool: 'reminders.list', args: { note: 'x'.repeat(9000) } } }]);
  try {
    const out = await t.runtime.chat('Which reminders do I have?');
    assert.match(out.steps[0]?.reason ?? '', /malformed/);
  } finally {
    await t.close();
  }
});
