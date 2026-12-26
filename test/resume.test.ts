import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime, type ChatReply } from '../src/runtime.ts';
import { Store } from '../src/store.ts';
import { activateSkillVersion, stageSkillPackage } from '../src/skills.ts';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await wait(25);
  }
}
const ADD = '{"action":{"tool":"reminders.add","args":{"title":"Call Ada","due":"2030-01-15T09:00:00+01:00"}}}';
/** Misato answers from a script (recording each prompt); Casper always approves. reminders.add is Blue by the Scrolls. */
async function setup(script: string[]) {
  const prompts: { steps: { tool?: string; outcome: string; reason?: string; result?: unknown }[] }[] = [];
  const model = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (c) => (raw += c))
      .on('end', () => {
        const r = JSON.parse(raw) as { messages: { content: string }[] };
        const casper = r.messages[0]!.content.startsWith('You are Casper');
        if (!casper) prompts.push(JSON.parse(r.messages.at(-1)!.content));
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: casper
                    ? '{"vote":"approve","reason":"Matches.","confidence":0.9}'
                    : (script.shift() ?? '{"reply":"done"}'),
                },
                finish_reason: 'stop',
              },
            ],
          }),
        );
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const home = mkdtempSync(join(tmpdir(), 'nerv-resume-'));
  const db = join(home, 'nerv.sqlite');
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      models: { local: { baseUrl: `http://127.0.0.1:${(model.address() as { port: number }).port}/v1`, model: 'm' } },
    }),
  );
  writeFileSync(join(home, 'scrolls.json'), JSON.stringify({ blue: ['reminders.add'] }), { mode: 0o600 });
  const runtimes: Runtime[] = [];
  const start = async () => {
    const r = new Runtime(db, undefined, home);
    runtimes.push(r);
    await r.ready();
    r.startResumer(100);
    const follow: ChatReply[] = [];
    r.onResumed((x) => follow.push(x));
    return { r, follow };
  };
  return {
    prompts,
    home,
    db,
    start,
    close: async () => {
      for (const r of runtimes) await r.close();
      await new Promise<void>((done) => model.close(() => done()));
      rmSync(home, { recursive: true, force: true });
    },
  };
}
test('after the owner approves, Misato resumes with the outcome, replies once and the sortie closes', async () => {
  const t = await setup([ADD, '{"reply":"Done: Ada is in your reminders."}']);
  try {
    const { r, follow } = await t.start();
    const chat = await r.chat('Remind me to call Ada');
    assert.equal(chat.waiting.length, 1);
    assert.match(chat.reply!, /^Waiting for your approval: reminders\.add \(“Call Ada”\)\./);
    assert.equal(
      (await r.events(chat.sortieId)).at(-1)!.kind,
      'misato.waiting',
      'the sortie stays open while it waits',
    );
    await r.decide(chat.waiting[0]!.approvalId, 'approve', 'telegram');
    await until(() => follow.length === 1);
    assert.equal(follow[0]!.reply, 'Done: Ada is in your reminders.');
    assert.equal(follow[0]!.sortieId, chat.sortieId);
    const resumed = t.prompts.at(-1)!.steps;
    assert.deepEqual(
      resumed.map((s) => [s.tool, s.outcome]),
      [
        ['reminders.add', 'approval'],
        ['reminders.add', 'grant'],
      ],
    );
    assert.match(resumed[1]!.reason!, /owner approved it; it ran/);
    assert.equal((resumed[1]!.result as { title: string }).title, 'Call Ada');
    assert.equal((await r.list()).length, 1);
    const kinds = (await r.events(chat.sortieId)).map((e) => e.kind);
    assert.ok(kinds.includes('context.intake'), 'resumed LCL records its provenance');
    assert.deepEqual(kinds.filter((k) => k !== 'context.intake').slice(-4), [
      'misato.resumed',
      'misato.step',
      'misato.reply',
      'sortie.done',
    ]);
    await wait(400);
    assert.equal(follow.length, 1, 'one resume per wait');
  } finally {
    await t.close();
  }
});
test('a rejection resumes too, nothing runs; a decision made outside the service (CLI) is found by the sweep', async () => {
  const t = await setup([ADD, '{"reply":"Understood, I did not add it."}', ADD, '{"reply":"Added now."}']);
  try {
    const { r, follow } = await t.start();
    const first = await r.chat('Remind me to call Ada');
    await r.decide(first.waiting[0]!.approvalId, 'reject', 'api');
    await until(() => follow.length === 1);
    assert.equal(follow[0]!.reply, 'Understood, I did not add it.');
    assert.equal((await r.list()).length, 0);
    assert.match(t.prompts.at(-1)!.steps.at(-1)!.reason!, /did not approve it \(reject\); nothing ran/);
    const second = await r.chat('Remind me to call Ada');
    const cli = new Store(t.db);
    try {
      cli.decide(second.waiting[0]!.approvalId, 'approve', 'cli');
    } finally {
      cli.close();
    }
    await until(() => follow.length === 2);
    assert.equal(follow[1]!.reply, 'Added now.');
    assert.equal((await r.list()).length, 1);
  } finally {
    await t.close();
  }
});
test('the resume lives in the ledger: decided while the service was down, it resumes after a restart', async () => {
  const t = await setup([ADD, '{"reply":"Done after the restart."}']);
  try {
    const a = await t.start();
    const chat = await a.r.chat('Remind me to call Ada');
    await a.r.close();
    const cli = new Store(t.db);
    try {
      cli.decide(chat.waiting[0]!.approvalId, 'approve', 'cli');
    } finally {
      cli.close();
    }
    const b = await t.start();
    await until(() => b.follow.length === 1);
    assert.equal(b.follow[0]!.reply, 'Done after the restart.');
    const claimed = new Store(t.db);
    try {
      assert.equal(claimed.ledger.claimResume(chat.sortieId), null, 'a claimed resume is never handed out twice');
    } finally {
      claimed.close();
    }
  } finally {
    await t.close();
  }
});
test('after the owner approves, an action proposed again is not run twice: the follow-up says it is done', async () => {
  // Owner report 2026-11-05 (Tabgha, small model): the resumed loop re-proposed the approved action until the step limit.
  const t = await setup([ADD, ADD, ADD, ADD]);
  try {
    const { r, follow } = await t.start();
    const chat = await r.chat('Remind me to call Ada');
    await r.decide(chat.waiting[0]!.approvalId, 'approve', 'telegram');
    await until(() => follow.length === 1);
    assert.equal(follow[0]!.reply, 'Done: reminders.add (“Call Ada”).');
    assert.equal((await r.list()).length, 1, 'it ran once, at the approval');
  } finally {
    await t.close();
  }
});
test('"why S-…?" is answered from the ledger, without the model: the ballot, every seat, the owner\'s decision and what ran, in the request\'s language (B-004)', async () => {
  const t = await setup([ADD, '{"reply":"Done: Ada is in your reminders."}']);
  try {
    const { r, follow } = await t.start();
    const chat = await r.chat('Remind me to call Ada');
    await r.decide(chat.waiting[0]!.approvalId, 'approve', 'telegram');
    await until(() => follow.length === 1);
    const asked = t.prompts.length;
    const ref = `S-${chat.sortieId.slice(0, 4).toUpperCase()}`;
    const en = (await r.chat(`why ${ref} approved?`)).reply!;
    assert.match(en, new RegExp(`^${ref} · “Remind me to call Ada” · Status: done\\.`));
    assert.match(en, /reminders\.add · Pattern \w+: needed your approval \(/);
    assert.match(en, /Ballot: [^\n]*Casper approve — Matches\./, 'every seat with its vote and reason');
    assert.match(en, /You approved it on [^\n]+ via Telegram\./);
    assert.match(en, /It ran\./);
    const it = (await r.chat(`perché ${ref} è stata approvata?`)).reply!;
    assert.match(it, /Votazione: [^\n]*Casper approva/);
    assert.match(it, /L'hai approvata il [^\n]+ da Telegram\./);
    assert.match(it, /È stata eseguita\./);
    // Ids are random and each question above is a sortie too: the reference asked for is one that none of them has.
    const taken = new Set((await r.sorties()).map((s) => s.id.slice(0, 4).toUpperCase()));
    const free = ['FFFF', 'EEEE', 'DDDD', 'CCCC', 'BBBB', 'AAAA'].find((id) => !taken.has(id))!;
    assert.equal((await r.chat(`why S-${free} was approved?`)).reply, `No sortie S-${free} in this base's records.`);
    assert.equal(t.prompts.length, asked, 'the model was not asked');
  } finally {
    await t.close();
  }
});
test('a sortie a restart cut off is closed as interrupted with a reply saying what ran; one waiting for the owner stays; nothing runs again (B-013)', async () => {
  const t = await setup([ADD]);
  try {
    const { r } = await t.start();
    const waiting = await r.chat('Remind me to call Ada');
    assert.equal(waiting.waiting.length, 1, 'this one waits for the owner');
    const cut = (await r.nervous.call('sorties.open', {
      title: 'Remind me on Tabgha tomorrow at 9 pm to water the plants',
      source: 'misato',
    })) as string;
    await r.nervous.call('misato.note', {
      sortieId: cut,
      kind: 'misato.request',
      payload: { text: 'Remind me on Tabgha tomorrow at 9 pm to water the plants' },
    });
    const cutIt = (await r.nervous.call('sorties.open', {
      title: 'ricordami di bere acqua',
      source: 'misato',
    })) as string;
    await r.close();
    const { r: after, follow } = await t.start();
    assert.equal(await after.closeInterrupted(), 2);
    const events = await after.events(cut);
    assert.deepEqual(
      events.slice(-2).map((e) => e.kind),
      ['misato.reply', 'sortie.failed'],
    );
    assert.equal(
      (events.at(-2)!.payload as { text: string }).text,
      'Interrupted by a restart while working on “Remind me on Tabgha tomorrow at 9 pm to water the plants”. Nothing had run yet. I will not carry on by myself: ask again if you still want it.',
    );
    assert.match(
      ((await after.events(cutIt)).at(-2)!.payload as { text: string }).text,
      /^Interrotto da un riavvio mentre lavoravo a “ricordami di bere acqua”\. Non si era fatto ancora nulla\./,
      "in the request's language",
    );
    assert.deepEqual(follow.map((f) => f.sortieId).sort(), [cut, cutIt].sort(), 'the owner is told, once each');
    assert.equal(
      (await after.events(waiting.sortieId)).at(-1)!.kind,
      'misato.waiting',
      'the one waiting for the owner is left alone',
    );
    const mine = (await after.nervous.call('sorties.open', { title: 'new', source: 'misato' })) as string;
    assert.equal(await after.closeInterrupted(), 0, 'nothing left, and a sortie of this run is never touched');
    assert.equal((await after.events(mine)).at(-1)!.kind, 'sortie.opened');
  } finally {
    await t.close();
  }
});
test('B-069: after an approval expires, the same action proposed again gets no second card; the sortie closes with a reply', async () => {
  const t = await setup([ADD, ADD, '{"reply":"never reached"}']);
  try {
    const { r, follow } = await t.start();
    const first = await r.chat('Remind me to call Ada');
    assert.equal(first.waiting.length, 1);
    const cli = new Store(t.db);
    try {
      const expires = cli.approvals()[0]!.expires;
      assert.equal(cli.expire(new Date(Date.parse(expires) + 1)), 1);
    } finally {
      cli.close();
    }
    await until(() => follow.length === 1);
    assert.match(t.prompts.at(-1)!.steps.at(-1)!.reason!, /expired before the owner decided; nothing ran/);
    assert.equal(follow[0]!.waiting.length, 0);
    assert.match(follow[0]!.reply ?? '', /expired unanswered; I will not ask again/);
    assert.equal((await r.approvals()).length, 0);
    assert.notEqual((await r.sorties())[0]!.closed, null);
    assert.equal((await r.list()).length, 0);
  } finally {
    await t.close();
  }
});
test('B-069: after the owner rejects, the same action proposed again gets no second card either', async () => {
  const t = await setup([ADD, ADD, '{"reply":"never reached"}']);
  try {
    const { r, follow } = await t.start();
    const first = await r.chat('Remind me to call Ada');
    await r.decide(first.waiting[0]!.approvalId, 'reject', 'api');
    await until(() => follow.length === 1);
    assert.equal(follow[0]!.waiting.length, 0);
    assert.match(follow[0]!.reply ?? '', /you rejected reminders\.add; I will not ask again/);
    assert.equal((await r.approvals()).length, 0);
    assert.notEqual((await r.sorties())[0]!.closed, null);
  } finally {
    await t.close();
  }
});
test('a resume after an answer and an approval keeps the skill of the original request (F-146-T03)', async () => {
  const t = await setup([
    '{"ask":"Di quale giorno?"}',
    '{"action":{"tool":"reminders.list","args":{}}}',
    '{"reply":"Domani non manca nulla."}',
  ]);
  try {
    // An invented read-only skill; its read is Blue here so the sortie waits for the owner and resumes.
    writeFileSync(join(t.home, 'scrolls.json'), JSON.stringify({ blue: ['reminders.list'] }), { mode: 0o600 });
    stageSkillPackage(t.home, {
      manifest: {
        id: 'reminder-review',
        version: '1.2.0',
        title: 'Promemoria: cosa manca?',
        domain: 'reminders',
        description: 'Invented read-only skill for the resume test.',
        requiredCapabilities: ['reminders.list'],
        triggers: ['cosa manca nei promemoria'],
        createdAt: '2026-11-27T00:00:00.000Z',
      },
      instructions: 'Leggi i promemoria con reminders.list e rispondi in una riga.\n',
    });
    activateSkillVersion(t.home, 'reminder-review', '1.2.0', { ownerApproved: true });
    const { r, follow } = await t.start();
    await r.chat('Cosa manca nei promemoria?', 'telegram:1');
    const answered = await r.chat('domani', 'telegram:1');
    assert.equal(answered.waiting.length, 1);
    await r.decide(answered.waiting[0]!.approvalId, 'approve', 'telegram');
    await until(() => follow.length === 1);
    assert.match(
      follow[0]!.reply ?? '',
      /^Domani non manca nulla\.\n\nSkill: Promemoria: cosa manca\? \(reminder-review 1\.2\.0\)$/,
    );
  } finally {
    await t.close();
  }
});
