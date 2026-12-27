// B-598-T02: a secret in a conversation is in no table, file or log; the open request goes on with it from memory, and
// after a restart NERV asks for it again. Across the joins: the real Runtime, processes and database; only the model
// and the coding agent are stand-ins. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import { asksForSecret, hideParts, redactValue } from '../src/chat-secrets.ts';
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
            // The file is there before its first line.
            .filter(Boolean)
            .map((l) => (JSON.parse(l) as { prompt: string }).prompt)
        : [],
    idle: () => until('the job ends', async () => !(await runtime!.codingJobList()).some((j) => j.state === 'running')),
    /** The files under the home that hold the secret or its start, the database with its log among them. */
    holding: (start = START) =>
      (readdirSync(home, { recursive: true }) as string[]).filter((file) => {
        const path = join(home, file);
        // Links are not followed: NERV's own Git folder in its data links to the repository's `packed-refs`, which may not
        // be there, and what a link leads to is not in the home, or is read there as itself.
        return path !== agentLog && lstatSync(path).isFile() && readFileSync(path).includes(start);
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

// No form says that this one is a secret: only the question does.
const BARE = 'Zebra-7731-invented';

it('after a restart a bare password in answer to NERV is used, and no file has it', posix, async (t) => {
  const w = await world(t, [
    job('List the files.'),
    job('Log in with <redacted>.'),
    job(`Log in with ${BARE}.`),
    { reply: `Logged in with ${BARE}.` },
  ]);
  const before = await w.start();
  const chat = await before.chat(
    `Start a coding job on alpha that lists the files, then one that logs in with password: ${BARE}`,
    'dashboard:b598',
  );
  assert.equal(chat.waiting.length, 1, JSON.stringify(chat));
  const runtime = await w.start();
  await runtime.decide(chat.waiting[0]!.approvalId, 'approve', 'dashboard');
  await until('the request goes on', () => w.follow.length === 1 && w.asked().length === 1);
  await w.idle();
  assert.match(w.follow[0]!.reply ?? '', /Send it again/, 'the mark in another form is the mark');

  const again = await runtime.chat(BARE, 'dashboard:b598');
  assert.equal(again.sortieId, chat.sortieId, 'the same request goes on');
  assert.equal(again.waiting.length, 1, JSON.stringify(again));
  assert.deepEqual(w.holding(BARE), [], 'while the card waits');
  await runtime.decide(again.waiting[0]!.approvalId, 'approve', 'dashboard');
  await until('the second job', () => w.follow.length === 2 && w.asked().length === 2);
  await w.idle();
  assert.equal(w.asked()[1], `Log in with ${BARE}.`);
  assert.deepEqual(w.holding(BARE), []);
});

for (const [asks, answer, value] of [
  ['Quale password uso?', 'usa cavallo batteria graffetta', 'cavallo batteria graffetta'],
  ['Which PIN opens it?', 'It is 482913, thanks', '482913'],
] as const)
  it(`the whole answer to "${asks}" stays out of every file, and its value after it`, posix, async (t) => {
    const w = await world(t, [{ ask: asks }, job(`Open it with ${value}.`), { reply: `Opened with ${value}.` }]);
    const runtime = await w.start();
    await runtime.chat('Start a coding job on alpha that opens the box', 'dashboard:b598');
    const chat = await runtime.chat(answer, 'dashboard:b598');
    assert.equal(chat.waiting.length, 1, JSON.stringify(chat));
    await runtime.decide(chat.waiting[0]!.approvalId, 'approve', 'dashboard');
    await until('the request goes on', () => w.follow.length === 1 && w.asked().length === 1);
    await w.idle();
    assert.deepEqual(w.asked(), [`Open it with ${value}.`]);
    assert.deepEqual(w.holding(value), []);
    assert.deepEqual(w.holding(answer), []);
  });

it(
  'an ordinary question about code hides nothing: the card names the repository, also after a restart',
  posix,
  async (t) => {
    const w = await world(t, [
      { ask: 'In which repository should the code go?' },
      job('List the files.'),
      { reply: 'Started on alpha.' },
    ]);
    const before = await w.start();
    await before.chat('Start a coding job that lists the files', 'dashboard:b598');
    const chat = await before.chat('alpha', 'dashboard:b598');
    assert.equal(chat.waiting.length, 1, JSON.stringify(chat));
    const [card] = await before.approvals(20);
    assert.equal(card!.card.args.repoId, 'alpha');
    assert.doesNotMatch(card!.card.reason, /A secret is hidden/);
    const runtime = await w.start();
    await runtime.decide(chat.waiting[0]!.approvalId, 'approve', 'dashboard');
    await until('the job starts', () => w.follow.length === 1 && w.asked().length === 1);
    await w.idle();
    assert.deepEqual(w.asked(), ['List the files.']);
    const said = (await runtime.events(chat.sortieId)).find((e) => e.kind === 'misato.answered');
    assert.equal((said!.payload as { text: string }).text, 'alpha');
  },
);

it('a question asks for a secret when it names one, or when the answer to "which code" reads like one', () => {
  for (const [question, answer] of [
    ['Which password?', 'alpha'],
    ['Quale password uso?', 'casa'],
    ['Which PIN opens it?', '4829'],
    ['What is the door code?', 'alpha'],
    ['Which code opens it?', '482913'],
    ['Which code opens it?', 'It is 482913, thanks'],
    ['Qual è il codice di accesso?', 'casa'],
    ['Quale codice apre la porta?', '482913'],
    ['Which API key should I use?', 'alpha'],
    ['Which token?', 'Zebra-7731'],
    ['Quale chiave uso?', 'Zebra-7731'],
    ['What is the code for the gate?', 'alpha'],
    ['Mi dai la chiave della cassaforte?', 'casa'],
  ] as const)
    assert.equal(asksForSecret(question, answer), true, `${question} ${answer}`);
  assert.equal(asksForSecret('Which PR has the door code?', '4829'), true, 'what it opens is said');
  for (const [question, answer] of [
    ['In which repository should the code go?', 'alpha'],
    ['In which repository should the code go?', 'alpha-2'],
    ['In quale repository metto il codice?', 'alpha2'],
    ['Which code should I change?', 'the function in src/main2.ts'],
    ['Which code should I change?', 'the one of B-598-T02'],
    ['Qual è il codice postale?', '20121'],
    ['What is the postal code?', '20121'],
    ['How many tokens may it use?', '200000'],
    ['Quanti token può usare?', '200000'],
    ['Where is the key?', 'under the vase'],
    ['Which repository?', 'alpha'],
    ['Which commit has the code?', 'a1b2c3d'],
    ['In quale commit è il codice?', 'a1b2c3d'],
    ['Which PR has the code?', '#2861'],
    ['Quale PR contiene il codice?', '#2861'],
    ['Which code style should I use?', 'standard17'],
    ['Quale stile di codice uso?', 'standard17'],
  ] as const)
    assert.equal(asksForSecret(question, answer), false, `${question} ${answer}`);
});

it('a field that names a target stays readable, unless it is the secret itself', () => {
  const args = { repoId: 'alpha', agent: 'claude', prompt: 'Use alpha', pin: 'alpha' };
  assert.deepEqual(hideParts({ args }, ['alpha']).args, { ...args, prompt: 'Use [redacted]', pin: '[redacted]' });
  assert.deepEqual(hideParts({ args: { repoId: 'Zebra-7731' } }, ['Zebra-7731']).args, { repoId: '[redacted]' });
});

it('the value of a secret answer is hidden wherever the request repeats it, and nothing else is', () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chat-secrets-'));
  const store = new Store(join(home, 'nerv.db'));
  try {
    const { ledger } = store;
    const answered = (question: string, answer: string) => {
      const id = ledger.openSortie('misato', 'A request', 'trusted');
      ledger.note(id, 'misato.request', { text: 'Open the box', conversation: 'cli' });
      ledger.ask(id, question, 'cli');
      ledger.answer('cli', ledger.question('cli')!.sequence, answer);
      return id;
    };
    const shown = (id: string) => ledger.events(id, 0, 50).map((e) => e.payload) as Record<string, unknown>[];
    const id = answered('Which code opens it?', '482913');
    assert.equal(shown(id).at(-1)!.text, '[redacted]');
    const args = { repoId: 'alpha', agent: 'claude', prompt: 'Use 482913', pin: 482913, more: ['x482913', '482913'] };
    const { actionId, approvalId } = ledger.propose(id, { tool: 'coding.start_job', args, stage: 'production' });
    const [card] = ledger.pendingApprovals();
    assert.deepEqual(card!.card.args, {
      ...args,
      prompt: 'Use [redacted]',
      pin: '[redacted]',
      more: ['x482913', '[redacted]'],
    });
    assert.match(card!.card.reason, /A secret is hidden on this card/);
    ledger.decide(approvalId!, 'reject', 'owner');
    ledger.finished(id, actionId, 'coding.start_job', { error: `${'y '.repeat(248)}482913` });
    ledger.reply(id, `${'z '.repeat(1998)}482913`);
    ledger.close(id, 'failed', new Date(), 'Not with 482913');
    assert.doesNotMatch(JSON.stringify(shown(id)), / 4829/);

    // A word of an answer is no part of NERV's own fields; an answer to another question stays as it is.
    const own = answered('Do you want a new password?', 'done');
    ledger.note(own, 'misato.step', { step: { tool: 'coding.start_job', outcome: 'done', error: 'done' } as never });
    assert.deepEqual(shown(own).at(-1)!.step, { tool: 'coding.start_job', outcome: 'done', error: '[redacted]' });
    ledger.close(own, 'done');
    const plain = answered('Which repository?', 'alpha');
    assert.equal(shown(plain).at(-1)!.text, 'alpha');
    ledger.close(plain, 'done');
    // The answer of one request is not hidden in another.
    const other = ledger.openSortie('misato', 'Another', 'trusted');
    ledger.note(other, 'misato.request', { text: 'Print 482913 labels' });
    assert.equal(shown(other).at(-1)!.text, 'Print 482913 labels');
  } finally {
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});

it('NERV hides a secret as people write it in a chat, and leaves ordinary text', () => {
  const x = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (const [said, value] of [
    ['la password è Pippo-1234', 'Pippo'],
    ["la password del router e' Pippo-1234.", 'Pippo'],
    ['La mia password è zebra', 'zebra'],
    ['the password is Hunter2-xyz', 'Hunter2'],
    ['password Hunter2-xyz', 'Hunter2'],
    ['pwd=Hunter2-xyz', 'Hunter2'],
    ["parola d'ordine: Hunter2-xyz", 'Hunter2'],
    ['chiave: abcd1234efgh5678', 'abcd1234'],
    ['api-key: abcd1234efgh5678', 'abcd1234'],
    ['the api key is abcd1234efgh5678', 'abcd1234'],
    ['PIN 123456', '123456'],
    ['il pin è 1234', '1234'],
    // In parts, so that no scanner takes the line for a real one.
    ['glpat-' + 'abcdefghij0123456789', 'abcdefghij'],
    [`npm_${x}`, 'abcdefghij'],
    [`hf_${x}`, 'abcdefghij'],
    [`sk_live_${x}`, 'abcdefghij'],
    ['123456789:' + 'AA' + 'Eabcdefghijklmnopqrstuvwxyz012345', 'AAEabc'],
    ['password: quanto-7731?', '7731'],
  ] as const) {
    const kept = redactValue(said);
    assert.ok(!kept.includes(value), `${said} -> ${kept}`);
    assert.match(kept, /\[redacted\]/);
    assert.equal(redactValue(kept), kept, 'hiding again changes nothing');
  }
  for (const said of [
    'Token: quanti ne ho usati oggi?',
    'Password: come la cambio?',
    'sk-learn-modello-di-prova-lungo-nome',
    '{"key":"B-598","title":"x"}',
    '{"keyboard":"it"}',
    'la password è sbagliata',
    'The password is wrong, what now?',
    'the password page is broken',
    'il pin della mappa',
    'la chiave è sotto il vaso',
    'key: Do maggiore',
    'Il token non funziona, puoi controllare?',
    'commit 916722465ec30fcf1ff513925b182c2906fda128',
  ])
    assert.equal(redactValue(said), said);
});

it('B-598-T04: NERV hides a secret with words before the colon, a code that opens something, and a name with its password', () => {
  for (const [said, ...values] of [
    ['la password per la stampante: Gufo-5521', 'Gufo'],
    ['password del router di casa : gufo5521', 'gufo'],
    ['Password della stampante: gufo', 'gufo'],
    ['the password for the printer: Owl-5521', 'Owl'],
    ['passphrase of the backup disk: "brown owl 5521"', 'brown', '5521'],
    ['il codice del portone 73915', '73915'],
    ['Codice del cancello: 73915#', '73915'],
    ["il codice dell'allarme di casa è 73915", '73915'],
    ['codice per la cassaforte A7391', 'A7391'],
    ['the gate code is 73915', '73915'],
    ['alarm code 73915', '73915'],
    ['the code for the front door is 73915', '73915'],
    ['le credenziali della stampante sono gufo / Nido-5521', 'gufo', 'Nido'],
    ['credenziali: gufo/nido5521', 'gufo', 'nido'],
    ['credenziali: gufo/Nido12xy', 'gufo', 'Nido'],
    ['credenziali: gufo/Nido_12', 'gufo', 'Nido'],
    ['credentials: owl/Ne5st', 'owl', 'Ne5st'],
    ['le credenziali sono gufo/Nido12xy', 'gufo', 'Nido'],
    ['The credentials are owl / Nest-5521.', 'owl', 'Nest'],
    ['credentials for the printer: owl:Nest-5521', 'owl', 'Nest'],
    ['il codice della porta è 73915', '73915'],
    ['codice della porta: 73915', '73915'],
    ['la password del wifi: Gufo', 'Gufo'],
    ['la password del wifi: guFo e basta', 'guFo'],
  ] as const) {
    const kept = redactValue(said);
    for (const value of values) assert.ok(!kept.includes(value), `${said} -> ${kept}`);
    assert.match(kept, /\[redacted\]/);
    assert.equal(redactValue(kept), kept, 'hiding again changes nothing');
  }
  for (const said of [
    'Password per la stampante: come la cambio?',
    'Password del router: Dove la trovo?',
    'Password for the printer: how do I change it?',
    'la password della stampante: scaduta',
    'password reset page: https://example.invalid/Reset1',
    'password manager: Bitwarden',
    'il codice della porta non funziona',
    'il codice della porta è cambiato nel 2024',
    'the code of the login page has 1200 lines',
    'the door code is wrong',
    'access codes 2024 report',
    'codice di sicurezza: vedi B-598-T04',
    'le credenziali sono sbagliate / scadute',
    'le credenziali sono in /etc/nerv/Casa1',
    'credentials in src/Config2.ts',
    'The credentials are at https://example.invalid/Page1',
    'credenziali: https://example.invalid/Page1',
    // A port, a line, a version, a file; who reads them; a sentence after the colon.
    'il codice della porta 8080',
    'il codice della porta COM3 non risponde',
    'codice per la porta USB2.0',
    'the code for the login at line 1200',
    'code for login v1.2.3',
    'main entry code src/main.ts2',
    'credentials are read/Written by NERV',
    'credentials are client/Server1',
    'credentials: client/Server1',
    'la password del wifi: Marco la sa',
  ])
    assert.equal(redactValue(said), said);
});

it('hiding a long text takes no time', () => {
  for (const part of [
    'key=',
    'token:',
    'api key',
    'password=',
    'a',
    'password ',
    'la password è ',
    'pin ',
    'token: come ',
    'password a b c d ',
    '1:',
    'key":"',
    'password per la stampante: ',
    'password a b c d: ',
    'codice della porta ',
    'codice della porta di casa è ',
    'credenziali sono a / ',
    'credenziali a b c d: ',
  ])
    for (const text of [part.repeat(Math.ceil(160_000 / part.length))]) {
      const from = performance.now();
      redactValue(text);
      assert.ok(performance.now() - from < 1000, part);
    }
});
