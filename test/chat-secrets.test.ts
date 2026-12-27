// B-598-T02: a secret in a conversation is in no table, file or log; the open request goes on with it from memory, and
// after a restart NERV asks for it again. Across the joins: the real Runtime, processes and database; only the model
// and the coding agent are stand-ins. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { databasePath } from '../src/config.ts';
import { MAX_REPLY_CHARS } from '../src/misato.ts';
import { Runtime, type ChatReply } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const posix = { skip: process.platform === 'win32' };
const SECRET = 'ghp_inventedINVENTED0123456789ABCD';
const START = 'ghp_inv';
const job = (prompt: string) => ({
  action: { tool: 'coding.start_job', args: { repoId: 'alpha', agent: 'claude', prompt } },
});

async function until(what: string, yes: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await yes())) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

/** A NERV home, a planner that says what the script says, and what it was sent. */
async function world(t: TestContext, script: object[]) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chat-secrets-'));
  const repo = join(home, 'alpha');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const planned: string[] = [];
  const model = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (chunk) => (raw += chunk))
      .on('end', () => {
        const { messages } = JSON.parse(raw) as { messages: { content: string }[] };
        const casper = messages[0]!.content.startsWith('You are Casper');
        if (!casper) planned.push(JSON.stringify(messages));
        const content = casper
          ? '{"vote":"approve","reason":"Matches the request.","confidence":0.9}'
          : JSON.stringify(script.shift() ?? { reply: 'done' });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((done) => model.listen(0, '127.0.0.1', done));
  const { port } = model.address() as { port: number };
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language: 'en',
      timeZone: 'Europe/Rome',
      models: { local: { baseUrl: `http://127.0.0.1:${port}/v1`, model: 'm' } },
      codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
    }),
  );
  // What the agent was asked: the one file that may hold the secret.
  const agentLog = join(home, 'coding-agent.log');
  let runtime: Runtime | undefined;
  t.after(async () => {
    await runtime?.close();
    await new Promise<void>((done) => {
      model.close(() => done());
      model.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  });
  const follow: ChatReply[] = [];
  return {
    planned,
    follow,
    /** NERV starts, or starts again. */
    start: async () => {
      await runtime?.close();
      runtime = new Runtime(databasePath(home), undefined, home, { codingAgentLog: agentLog });
      runtime.onResumed((reply) => follow.push(reply));
      await runtime.ready();
      runtime.startResumer(100);
      return runtime;
    },
    asked: () =>
      existsSync(agentLog)
        ? readFileSync(agentLog, 'utf8')
            .trim()
            .split('\n')
            .map((l) => (JSON.parse(l) as { prompt: string }).prompt)
        : [],
    idle: () => until('the job ends', async () => !(await runtime!.codingJobList()).some((j) => j.state === 'running')),
    /** The files under the home that hold the secret or its start, the database with its log among them. */
    holding: () =>
      (readdirSync(home, { recursive: true }) as string[]).filter((file) => {
        const path = join(home, file);
        return path !== agentLog && statSync(path).isFile() && readFileSync(path).includes(START);
      }),
  };
}

it('an answer that holds a secret goes on with it after the decision, and no file has it', posix, async (t) => {
  const w = await world(t, [
    { ask: `Which token? Not ${SECRET}x, I hope.` },
    job(`Read the list with ${SECRET}.`),
    { reply: `Started with ${SECRET}.` },
  ]);
  const runtime = await w.start();
  const question = await runtime.chat('Start a coding job on alpha that reads the list', 'dashboard:b598');
  assert.ok(question.question, JSON.stringify(question));
  const chat = await runtime.chat(`Use ${SECRET} for it`, 'dashboard:b598');
  assert.equal(chat.waiting.length, 1, JSON.stringify(chat));
  await runtime.decide(chat.waiting[0]!.approvalId, 'approve', 'dashboard');
  await until('the request goes on', () => w.follow.length === 1 && w.asked().length === 1);
  await w.idle();
  assert.deepEqual(w.asked(), [`Read the list with ${SECRET}.`]);
  assert.ok(w.planned.at(-1)!.includes(`Use ${SECRET} for it`), 'the model still has the answer as it was given');
  assert.equal((await runtime.sortie(chat.sortieId))?.status, 'done');
  const kinds = (await runtime.events(chat.sortieId)).map((e) => e.kind);
  for (const kind of ['misato.asked', 'misato.answered', 'misato.step', 'misato.reply'] as const)
    assert.ok(kinds.includes(kind), kind);
  assert.deepEqual(w.holding(), []);
});

it('after a restart NERV asks for the secret again, and never gives a tool the mark in its place', posix, async (t) => {
  const w = await world(t, [
    job('List the files.'),
    job('Read the list with [redacted].'),
    job(`Read the list with ${SECRET}.`),
    { reply: 'Both are started.' },
  ]);
  const before = await w.start();
  const chat = await before.chat(
    `Start a coding job on alpha that lists the files, then one that reads the list with ${SECRET}`,
    'dashboard:b598',
  );
  assert.equal(chat.waiting.length, 1, JSON.stringify(chat));
  const runtime = await w.start();
  await runtime.decide(chat.waiting[0]!.approvalId, 'approve', 'dashboard');
  await until('the request goes on', () => w.follow.length === 1 && w.asked().length === 1);
  await w.idle();
  assert.equal(w.follow[0]!.sortieId, chat.sortieId);
  assert.match(w.follow[0]!.reply ?? '', /does not keep secrets on disk.*[Ss]end it again/s);
  assert.ok(w.follow[0]!.question, 'it waits for the answer');
  assert.deepEqual(w.follow[0]!.waiting, []);
  assert.deepEqual(w.asked(), ['List the files.'], 'nothing ran with the mark');

  const again = await runtime.chat(`It is ${SECRET}`, 'dashboard:b598');
  assert.equal(again.sortieId, chat.sortieId, 'the same request goes on');
  assert.equal(again.waiting.length, 1, JSON.stringify(again));
  await runtime.decide(again.waiting[0]!.approvalId, 'approve', 'dashboard');
  await until('the second job', () => w.follow.length === 2 && w.asked().length === 2);
  await w.idle();
  assert.equal(w.asked()[1], `Read the list with ${SECRET}.`);
  assert.deepEqual(w.holding(), []);
});

it('a later request of the conversation has the ended one only with the secret hidden', posix, async (t) => {
  const w = await world(t, [
    { reply: 'Noted.' },
    job('Read the list with [redacted].'),
    { reply: 'The page says [redacted].' },
    { action: { tool: 'reminders.list', args: { query: '[redacted]' } } },
    { reply: 'None.' },
  ]);
  const runtime = await w.start();
  await runtime.chat(`Remember for now that the token is ${SECRET}`, 'dashboard:b598');
  const next = await runtime.chat('Start a coding job on alpha that reads the list with it', 'dashboard:b598');
  assert.ok(!w.planned.at(-1)!.includes(START));
  assert.match(next.reply ?? '', /Send it again/);
  assert.deepEqual(next.waiting, []);
  // The owner's own words may name the mark: where nothing was hidden it is a word like any other.
  const other = await runtime.chat('What does the page say in place of a name?', 'dashboard:other');
  assert.equal(other.reply, 'The page says [redacted].');
  const own = await runtime.chat('Find [redacted] in my reminders', 'dashboard:third');
  assert.doesNotMatch(own.reply ?? '', /Send it again/);
  assert.deepEqual(w.holding(), []);
});

it('a secret where a long text is cut leaves no part of it', posix, async (t) => {
  const w = await world(t, [
    { reply: 'x '.repeat(MAX_REPLY_CHARS / 2 - 6) + SECRET },
    { ask: 'y '.repeat(MAX_REPLY_CHARS / 2 - 6) + SECRET },
  ]);
  const runtime = await w.start();
  await runtime.chat('Tell me a long story', 'dashboard:b598');
  await runtime.chat('z '.repeat(244) + SECRET, 'dashboard:other');
  assert.deepEqual(w.holding(), []);
});

it('the original is kept only while its request is open', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chat-secrets-'));
  const store = new Store(join(home, 'nerv.db'));
  try {
    const { ledger } = store;
    const id = ledger.openSortie('misato', 'A request', 'trusted');
    ledger.note(id, 'misato.request', { text: `Use ${SECRET}`, conversation: 'cli' });
    const shown = (events: { payload: unknown }[]) => JSON.stringify(events.map((e) => e.payload));
    assert.ok(!shown(ledger.events(id)).includes(START), 'what the dashboard and the CLI read');
    assert.ok(shown(ledger.said(id)).includes(SECRET), 'what the request goes on with');
    ledger.close(id, 'done');
    assert.ok(!shown(ledger.said(id)).includes(START), 'an ended request has let go of it');
    ledger.note(id, 'misato.request', { text: `Late ${SECRET}` });
    assert.ok(!shown(ledger.said(id)).includes(START), 'and takes no new one');
    const plain = ledger.openSortie('misato', 'Another', 'trusted');
    ledger.note(plain, 'misato.request', { text: 'Water the plants' });
    assert.deepEqual(ledger.events(plain).at(-1)!.payload, { text: 'Water the plants' }, 'without one it is as before');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it('a resumed request reads the arguments as the owner corrected them, and the error with what was in it', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chat-secrets-'));
  const store = new Store(join(home, 'nerv.db'));
  try {
    const { ledger } = store;
    const resumed = (correct: boolean, restart = false) => {
      const id = ledger.openSortie('misato', 'A request', 'trusted');
      ledger.note(id, 'misato.request', { text: 'Start the job', conversation: 'cli' });
      const args = { repoId: 'alpha', agent: 'claude', prompt: `Use ${SECRET}` };
      const { actionId, approvalId } = ledger.propose(id, { tool: 'coding.start_job', args, stage: 'production' });
      ledger.note(id, 'misato.step', { step: { tool: 'coding.start_job', args, outcome: 'approval' }, actionId });
      ledger.note(id, 'misato.waiting', { approvalIds: [approvalId!] });
      if (correct) ledger.replaceArgs(actionId, { ...args, prompt: `Use ${SECRET} twice` });
      ledger.decide(approvalId!, 'reject', 'owner');
      ledger.finished(id, actionId, 'coding.start_job', { error: `Refused ${SECRET}` });
      const reader = restart ? new Store(join(home, 'nerv.db')) : store;
      try {
        // Lets go of the arguments of an action that ended.
        reader.ledger.expire();
        const claim = reader.ledger.claimResume(id)!;
        return { prompt: claim.decisions[0]!.args.prompt, error: claim.decisions[0]!.error, gone: claim.secretGone };
      } finally {
        if (restart) reader.close();
      }
    };
    const error = `Refused ${SECRET}`;
    assert.deepEqual(resumed(false), { prompt: `Use ${SECRET}`, error, gone: undefined });
    assert.deepEqual(resumed(true), { prompt: 'Use [redacted] twice', error, gone: true });
    assert.deepEqual(resumed(false, true), { prompt: 'Use [redacted]', error: 'Refused [redacted]', gone: true });
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
