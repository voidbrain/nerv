// B-598: a secret in an action's arguments or in its error is never kept in the ledger; what the owner approved still
// binds what runs, and the card says that something is hidden.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, type TestContext } from 'node:test';
import type { CodingJobs } from '../src/coding-job-runner.ts';
import { databasePath } from '../src/config.ts';
import { argsHash } from '../src/ledger.ts';
import { Runtime, type ChatReply } from '../src/runtime.ts';
import { Store } from '../src/store.ts';

const posix = { skip: process.platform === 'win32' };
const SECRET = 'ghp_inventedINVENTED0123456789ABCD';
const args = { repoId: 'alpha', agent: 'claude', prompt: `Read the list with ${SECRET}, then sort it.` };

const stores: Store[] = [];

function homeWith(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-action-secrets-'));
  t.after(() => {
    // Windows removes no folder while a database in it is open.
    for (const store of stores.splice(0)) if (store.db.isOpen) store.close();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language: 'en',
      timeZone: 'Europe/Rome',
      codingRepos: [{ id: 'alpha', localPath: '/nowhere/alpha', defaultBranch: 'main' }],
    }),
  );
  return home;
}

/** A store whose coding jobs only record what they were asked. */
function storeAt(t: TestContext, home: string) {
  const store = new Store(databasePath(home), undefined, { home });
  stores.push(store);
  const asked: unknown[] = [];
  const says: { refuses?: Error } = {};
  store.codingJobs = {
    start: (input: unknown) => {
      asked.push(input);
      if (says.refuses) throw says.refuses;
      return { jobId: 'job-1', state: 'running' };
    },
    startedWith: () => undefined,
    refusal: () => undefined,
    list: () => [],
  } as unknown as CodingJobs;
  return { store, asked, says };
}

/** The tables that hold the secret, or the start of it. */
function holding(store: Store): string[] {
  const tables = store.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  assert.ok(tables.some((table) => table.name === 'actions'));
  return tables
    .map((table) => table.name)
    .filter((name) => JSON.stringify(store.db.prepare(`SELECT * FROM "${name}"`).all()).includes('ghp_inv'));
}

function propose(store: Store) {
  const sortieId = store.ledger.openSortie('owner', `Start: ${args.prompt}`, 'trusted');
  const { approvalId } = store.runAction(sortieId, { tool: 'coding.start_job', stage: 'production', args });
  return { sortieId, approvalId: approvalId! };
}

it('a job’s task and error keep no secret, and what was approved is what runs', posix, (t) => {
  const { store, asked, says } = storeAt(t, homeWith(t));
  // The kept error is cut at 500 characters, which here is within the secret.
  says.refuses = new Error(`${'x'.repeat(480)} ${SECRET}`);
  const { sortieId, approvalId } = propose(store);
  assert.deepEqual(holding(store), []);
  const { card } = store.ledger.pendingApprovals()[0]!;
  assert.deepEqual(card.args, { ...args, prompt: 'Read the list with [redacted], then sort it.' });
  assert.match(card.reason, /hidden/);

  assert.match(store.decide(approvalId, 'approve', 'dashboard').error!, /^x+/);
  assert.deepEqual(asked, [args], 'the job gets the task as it was written');
  const grant = store.db.prepare('SELECT args_hash AS hash, used FROM grants').get() as { hash: string; used: string };
  assert.equal(grant.hash, argsHash(args));
  assert.ok(grant.used);
  assert.ok(store.ledger.events(sortieId).some((e) => e.kind === 'action.failed'));
  assert.deepEqual(holding(store), []);
});

it('a press keeps no secret either', posix, async (t) => {
  const { store, asked, says } = storeAt(t, homeWith(t));
  says.refuses = new Error(`Refused: ${SECRET}`);
  const start = { repoId: 'alpha', agent: 'claude' as const, task: args.prompt };
  await store.pressJob({ press: randomUUID(), from: 'dashboard', start });
  assert.deepEqual(asked, [args]);
  assert.deepEqual(holding(store), []);
});

it('a secret under a name that says so is hidden, at any depth, and an action without one is kept as it is', (t) => {
  const { store } = storeAt(t, homeWith(t));
  const sortieId = store.ledger.openSortie('misato', 'two', 'trusted');
  const kept = (given: Record<string, unknown>) => {
    const { actionId } = store.ledger.propose(sortieId, { tool: 'coding.start_job', stage: 'production', args: given });
    const row = store.db.prepare('SELECT args FROM actions WHERE id=?').get(actionId) as { args: string };
    return JSON.parse(row.args) as unknown;
  };
  assert.deepEqual(kept({ args: { password: 'one two', list: [SECRET, 3] } }), {
    args: { password: '[redacted]', list: ['[redacted]', 3] },
  });
  const plain = { prompt: 'Count the tokens.', keyword: 'list', maxTokens: 5 };
  assert.deepEqual(kept(plain), plain);
  assert.doesNotMatch(store.ledger.pendingApprovals()[1]!.card.reason, /hidden/);
});

it('after a restart the hidden value is gone: the card cannot start the job without it', posix, (t) => {
  const home = homeWith(t);
  const first = storeAt(t, home);
  const { approvalId } = propose(first.store);
  first.store.close();

  const { store, asked } = storeAt(t, home);
  assert.throws(() => store.decide(approvalId, 'approve', 'dashboard'), /secret/);
  assert.deepEqual(asked, []);
  assert.equal(store.ledger.pendingApprovals().length, 1, 'the card still waits');
  assert.equal(store.decide(approvalId, 'reject', 'dashboard').decision, 'reject');
});

it('a failed action whose secret was hidden is not sent again without it', posix, async (t) => {
  const { store, says } = storeAt(t, homeWith(t));
  says.refuses = new Error('No.');
  const { sortieId, approvalId } = propose(store);
  store.decide(approvalId, 'approve', 'dashboard');
  await assert.rejects(async () => store.retrySortie(sortieId), /secret/);
});

it('a secret typed in chat is hidden in conversation events and resume still works', posix, async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-chat-secrets-'));
  const repo = join(home, 'alpha');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'a.txt'), '1\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', ['-C', repo, '-c', 'user.email=t@example.invalid', '-c', 'user.name=t', 'commit', '-qm', 'a']);
  const script = [
    JSON.stringify({ action: { tool: 'coding.start_job', args } }),
    JSON.stringify({ reply: `Started the job with ${SECRET}.` }),
  ];
  const planned: string[] = [];
  const model = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (chunk) => (raw += chunk))
      .on('end', () => {
        const body = JSON.parse(raw) as { messages: { content: string }[] };
        const casper = body.messages[0]!.content.startsWith('You are Casper');
        if (!casper) planned.push(JSON.stringify(body.messages));
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: casper
                    ? '{"vote":"approve","reason":"Matches the request.","confidence":0.9}'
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
  const port = (model.address() as { port: number }).port;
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
  const agentLog = join(home, 'coding-agent.log');
  const db = databasePath(home);
  const runtime = new Runtime(db, undefined, home, { codingAgentLog: agentLog });
  t.after(async () => {
    await runtime.close();
    await new Promise<void>((done) => {
      model.close(() => done());
      model.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  });
  const follow: ChatReply[] = [];
  runtime.onResumed((reply) => follow.push(reply));
  await runtime.ready();
  runtime.startResumer(100);

  const chat = await runtime.chat(`Start a coding job on alpha with claude: ${args.prompt}`, 'dashboard:b598');
  assert.equal(chat.waiting.length, 1);
  await runtime.decide(chat.waiting[0]!.approvalId, 'approve', 'dashboard');

  const deadline = Date.now() + 10_000;
  while (follow.length === 0 || !existsSync(agentLog)) {
    if (Date.now() > deadline) throw new Error('timed out waiting for resume and coding job');
    await new Promise((done) => setTimeout(done, 25));
  }
  while ((await runtime.codingJobList()).some((job) => job.state === 'running')) {
    if (Date.now() > deadline) throw new Error('timed out waiting for coding job to finish');
    await new Promise((done) => setTimeout(done, 25));
  }

  assert.equal(follow.length, 1);
  assert.equal(follow[0]!.sortieId, chat.sortieId);
  assert.equal((await runtime.sortie(chat.sortieId))?.status, 'done');
  const started = JSON.parse(readFileSync(agentLog, 'utf8').trim()) as { prompt: string };
  assert.equal(started.prompt, args.prompt, 'the approved coding job runs with the real task');

  assert.equal(planned.length, 2);
  assert.ok(planned[1]!.includes(SECRET), 'after the decision the model still plans with the real request');

  const events = await runtime.events(chat.sortieId);
  for (const kind of ['misato.request', 'misato.step', 'misato.reply'] as const) {
    const matching = events.filter((e) => e.kind === kind);
    assert.ok(matching.length > 0, `${kind} was recorded`);
    assert.equal(JSON.stringify(matching).includes('ghp_inv'), false, `${kind} holds no secret`);
  }
  const dbStore = new Store(db);
  try {
    assert.equal(holding(dbStore).length, 0, 'no table of the ledger holds the secret');
  } finally {
    dbStore.close();
  }
});
