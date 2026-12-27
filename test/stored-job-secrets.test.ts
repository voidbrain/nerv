// B-550-T08: job texts stored before B-550-T03 keep what they hold in SQLite, and every place that reads them
// (nerv eva jobs, the inbox page and Telegram, a queue's reasons) shows their secrets hidden. Invented values only.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import {
  codingNoticeHtml,
  codingNoticeText,
  digestLine,
  readCodingJobNotice,
  type CodingJobNotice,
} from '../src/coding-job-notice.ts';
import { databasePath } from '../src/config.ts';
import { EvaJobs, type EvaReceipt } from '../src/eva-jobs.ts';
import { DEFAULT_QUEUE_RUNNER } from '../src/queue-runs.ts';
import { QueueSupervisor } from '../src/queue-supervisor.ts';
import type { StoreApi } from '../src/runtime.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { TelegramApi, TelegramChannel } from '../src/telegram.ts';
import { fakeBotApi, until } from './fixtures/delivery-fakes.ts';

const X = 'inventedINVENTED0123456789';
const TOKEN = `ghp_${X}`;
const KEY = `sk-ant-${X}`;
const AT = '2026-12-20T10:00:00.000Z';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function makeHome(extra: Record<string, unknown> = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'nerv-b550-t08-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port: 4317,
      language: 'en',
      timeZone: 'UTC',
      models: {},
      base: { id: 'NERV-01', name: 'NERV-01' },
      brief: { at: '08:00' },
      ...extra,
    }),
  );
  return home;
}

function openStore(home?: string): Store {
  const store = home ? new Store(databasePath(home), undefined, { home }) : new Store(':memory:');
  cleanups.push(() => store.close());
  return store;
}

function cell(store: Store, sql: string, ...params: (string | number)[]): string {
  const row = store.db.prepare(sql).get(...params) as Record<string, string>;
  return Object.values(row)[0]!;
}

async function startServer(
  store: Store,
  token: string,
): Promise<{ origin: string; headers: { authorization: string } }> {
  const server = makeServer(store, token, { language: 'en', timeZone: 'UTC' });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  );
  const { port } = server.address() as AddressInfo;
  return { origin: `http://127.0.0.1:${port}`, headers: { authorization: `Bearer ${token}` } };
}

const runCli = (home: string, ...args: string[]) =>
  new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
    execFile(
      process.execPath,
      ['src/cli.ts', ...args],
      { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
      (err, stdout, stderr) => done({ status: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    ),
  );

describe('B-550-T08 stored job texts show secrets hidden without changing stored data', () => {
  it('old EVA receipt: EvaJobs and nerv eva jobs hide the secret and keep the stored row', async () => {
    const home = makeHome();
    const store = openStore(home);
    const sortie = store.ledger.openSortie('owner', 'old coding job', 'trusted');
    const rawDetail = `claude exit 1: failed with ${TOKEN} and ${KEY} Acted by: claude.`;
    store.db
      .prepare(
        'INSERT INTO eva_jobs(id, sortie_id, lock_key, hash, state, started, ended, detail, runner, runner_started) ' +
          "VALUES(?, ?, ?, ?, 'failed', ?, ?, ?, 0, '')",
      )
      .run('coding-old-1', sortie, 'coding:alpha', 'claude:', AT, AT, rawDetail);

    const jobs = new EvaJobs(store.db);
    const one = jobs.receipt('coding-old-1')!;
    assert.ok(!one.detail!.includes(X));
    assert.match(one.detail!, /failed with \[redacted\] and \[redacted\]/);
    assert.equal(jobs.list()[0]!.detail, one.detail);

    const cli = await runCli(home, 'eva', 'jobs');
    assert.equal(cli.status, 0, cli.stderr);
    const listed = JSON.parse(cli.stdout) as EvaReceipt[];
    assert.ok(!cli.stdout.includes(X));
    assert.match(listed[0]!.detail ?? '', /\[redacted\]/);

    assert.equal(cell(store, 'SELECT detail FROM eva_jobs WHERE id = ?', 'coding-old-1'), rawDetail);
  });

  it('old inbox notice: inbox page, API, CLI inbox and Telegram hide the secret and keep stored rows', async () => {
    const home = makeHome({ notices: { telegramLevel: 'all' } });
    const store = openStore(home);
    const rawMessage = `Coding job old-1 (alpha, claude) failed: Used ${TOKEN} here.`;
    const rawNotice: CodingJobNotice = {
      outcome: 'failed',
      jobId: 'old-1',
      repoId: 'alpha',
      stepId: 'B-550-T08',
      title: `Fix with ${KEY}`,
      queue: 1,
      summary: `${'word '.repeat(52)}${TOKEN} after`,
    };
    const rawNoticeJson = JSON.stringify(rawNotice);
    const rawPlain = `Q-01 is stuck on alpha:F-001-T01:\nLast lines of the log:\nAPI_KEY=${KEY}`;
    const rawFallback = `Fallback notice holding ${TOKEN}`;
    const rawDigest = `Held info holding ${TOKEN}`;

    const addDelivery = store.db.prepare(
      'INSERT INTO deliveries(id, reminder_id, kind, message, created, read_at) VALUES(?, NULL, ?, ?, ?, NULL)',
    );
    addDelivery.run('d-job', 'coding_job', rawMessage, AT);
    store.db.prepare('INSERT INTO delivery_coding_jobs(delivery_id, notice) VALUES(?, ?)').run('d-job', rawNoticeJson);
    addDelivery.run('d-plain', 'brief', rawPlain, '2026-12-20T10:01:00.000Z');
    addDelivery.run('d-fallback', 'brief', rawFallback, '2026-12-20T10:02:00.000Z');
    store.deliveryChannels.queuePush('d-fallback', new Date('2026-12-20T10:02:00.000Z'));
    store.deliveryChannels.record('d-fallback', 'push', 'failed', new Date('2026-12-20T10:02:01.000Z'), 'down');
    addDelivery.run('d-held', 'brief', rawDigest, '2026-12-20T10:03:00.000Z');
    store.db.prepare("INSERT INTO delivery_levels(delivery_id, level, held) VALUES('d-held', 'info', 1)").run();

    // Direct notice helpers hide secrets before cutting to the 280-character summary bound.
    const parsedNotice = readCodingJobNotice(rawNoticeJson)!;
    for (const rendered of [
      parsedNotice.title ?? '',
      parsedNotice.summary ?? '',
      codingNoticeHtml(rawNotice),
      codingNoticeText(rawNotice),
      digestLine(rawPlain, null, 'en'),
    ]) {
      assert.ok(!rendered.includes(X), rendered);
      assert.match(rendered, /\[redacted\]/, rendered);
    }

    // Inbox page endpoints and store.inbox() hide the secret.
    const { origin, headers } = await startServer(store, 'b'.repeat(32));
    for (const path of ['/api/inbox/history', '/api/inbox', '/api/inbox/page']) {
      const response = await fetch(`${origin}${path}`, { headers });
      assert.equal(response.status, 200, path);
      const bodyText = await response.text();
      assert.ok(!bodyText.includes(X), path);
      assert.match(bodyText, /\[redacted\]/, path);
    }
    const localInbox = JSON.stringify(store.inbox());
    assert.ok(!localInbox.includes(X));
    assert.match(localInbox, /\[redacted\]/);

    // Telegram delivers the old coding-job notice, plain notice, fallback and daily digest with secrets hidden.
    const botToken = `123456:${'s'.repeat(35)}`;
    const bot = await fakeBotApi(botToken);
    cleanups.push(() => bot.close());
    const statePath = join(home, 'telegram-state.json');
    writeFileSync(statePath, JSON.stringify({ cards: [], inbox: { sequence: 0 } }));
    const channel = new TelegramChannel({
      api: new TelegramApi(botToken, bot.base),
      store: store as unknown as StoreApi,
      chatId: 5150,
      statePath,
      log: () => {},
      pushFallbackMs: 0,
    });
    cleanups.push(() => channel.stop());
    await channel.start(30);
    store.tick(new Date('2026-12-21T09:00:00.000Z'));
    await until(() => bot.sent.length >= 4);

    const allTelegram = bot.sent.join('\n');
    assert.ok(!allTelegram.includes(X), allTelegram);
    assert.match(allTelegram, /\[redacted\]/);
    assert.match(allTelegram, /B-550-T08/);
    assert.match(allTelegram, /Fallback notice holding \[redacted\]/);
    assert.match(allTelegram, /Held info holding \[redacted\]/);

    // Stored rows stay untouched.
    assert.equal(cell(store, 'SELECT message FROM deliveries WHERE id = ?', 'd-job'), rawMessage);
    assert.equal(cell(store, 'SELECT notice FROM delivery_coding_jobs WHERE delivery_id = ?', 'd-job'), rawNoticeJson);
    assert.equal(cell(store, 'SELECT message FROM deliveries WHERE id = ?', 'd-plain'), rawPlain);
    assert.equal(cell(store, 'SELECT message FROM deliveries WHERE id = ?', 'd-fallback'), rawFallback);
    assert.equal(cell(store, 'SELECT message FROM deliveries WHERE id = ?', 'd-held'), rawDigest);
  });

  it('old queue reasons: QueueGrants, QueueStore, API and supervisor hide secrets and keep stored rows', async () => {
    const store = openStore();
    const q = store.queues();
    const t0 = new Date('2026-12-20T09:00:00.000Z');
    const t1 = new Date('2026-12-20T10:00:00.000Z');
    const t2 = new Date('2026-12-20T11:00:00.000Z');
    const [iso0, iso1, iso2] = [t0.toISOString(), t1.toISOString(), t2.toISOString()];
    const step = 'alpha:F-001-T01';
    const step2 = 'alpha:F-001-T02';
    const rawJobReason = `failed: claude exit 1 with ${TOKEN}`;
    const rawGrantReason = `no card: error with ${KEY}`;
    const rawStandingReason = `ended after ${TOKEN}`;
    const rawStepNote = `skipped with ${TOKEN}`;
    const rawSweepNote = `sweep saw ${KEY}`;
    const rawReport = `Landed: none\nFailed: ${step} (${TOKEN})\nWaiting on the owner: none\nNext batch: none`;
    const rawLateReason = `check failed with ${TOKEN}`;
    const rawStuckJson = JSON.stringify([{ kind: 'skipped', step, note: rawStepNote }]);

    // Batch 1 (past) and batch 2 (current), both skipping `step` so skippedTwice and carried also read it.
    q.freeze(1, [step], t0);
    q.progress(1, step, { state: 'skipped', note: rawStepNote }, t0);
    q.sweep(1, 'skipped', rawSweepNote, t0);
    q.report(1, rawReport, t0);
    q.freeze(1, [step], t1);
    q.progress(1, step, { state: 'skipped', note: rawStepNote }, t1);

    // Queue 2 holds an approved batch with two failed jobs (triggers QueueSupervisor stuck logTail) and a standing grant.
    q.freeze(2, [step2], t1);
    const stepsJson = JSON.stringify([{ step: step2, repo: 'alpha', runner: 'claude', model: 'default' }]);
    const addGrant = store.db.prepare(
      'INSERT INTO queue_grants(queue, batch, frozen, approval, state, steps, round, reason, created, decided) ' +
        'VALUES(?, ?, ?, ?, ?, ?, 1, ?, ?, ?)',
    );
    addGrant.run(1, 2, iso1, 'ap-1', 'refused', stepsJson, rawGrantReason, iso1, iso1);
    addGrant.run(2, 1, iso1, 'ap-2', 'approved', stepsJson, null, iso1, iso1);
    store.db
      .prepare(
        'INSERT INTO queue_standing(id, queue, runner, model, until, steps, approval, state, reason, created, ' +
          "decided, base) VALUES('st-1', 1, 'claude', 'default', NULL, NULL, 'ap-s', 'ended', ?, ?, ?, NULL)",
      )
      .run(rawStandingReason, iso0, iso1);
    const addJob = store.db.prepare(
      'INSERT INTO queue_jobs(queue, batch, step, job_id, runner, model, state, round, reason, started, ' +
        "ended, cause) VALUES(2, 1, ?, ?, 'claude', 'default', 'failed', 1, ?, ?, ?, 'crash')",
    );
    addJob.run(step2, 'job-old-1', rawJobReason, iso1, iso1);
    addJob.run(step2, 'job-old-2', rawJobReason, iso2, iso2);
    store.db
      .prepare('INSERT INTO queue_stuck(queue, reasons, causes, since, said) VALUES(3, ?, \'["skipped"]\', ?, NULL)')
      .run(rawStuckJson, iso1);
    store.db
      .prepare(
        'INSERT INTO queue_late_sweeps(step, pr, verdict, reason, checked, said) ' +
          "VALUES(?, 12, 'owner', ?, ?, NULL)",
      )
      .run(step, rawLateReason, iso1);

    // Direct store and grants readers hide the secrets.
    for (const value of [
      q.grants.jobs(2, 1),
      q.grants.get(1, 2),
      q.grants.standing(1),
      q.grants.standingById('st-1'),
      q.current(1),
      q.served(),
      q.past(t2, 2),
      q.closing(1, 1),
      q.skippedTwice(),
      q.keptStuck(3),
      q.unsaidStuck(),
      q.lateSweeps(),
    ]) {
      const json = JSON.stringify(value);
      assert.ok(!json.includes(X), json);
      assert.match(json, /\[redacted\]/, json);
    }

    // Served queue-batches HTTP endpoint hides the secrets.
    const { origin, headers } = await startServer(store, 'q'.repeat(32));
    const response = await fetch(`${origin}/api/live-index/queue-batches`, { headers });
    assert.equal(response.status, 200);
    const bodyText = await response.text();
    assert.ok(!bodyText.includes(X), bodyText);
    assert.match(bodyText, /\[redacted\]/);

    // QueueSupervisor reads the refused grant reason (status.wait) and failed job reason (stuck logTail notice).
    const notices: string[] = [];
    const supervisor = new QueueSupervisor({
      db: store.db,
      settings: () => ({ queues: 2 }),
      nodes: async () => [],
      repos: () => ['alpha'],
      queueRunner: () => DEFAULT_QUEUE_RUNNER,
      localModel: () => undefined,
      language: () => 'en',
      note: () => undefined,
      approval: () => null,
      act: async () => ({ outcome: 'reject', reason: 'unused' }),
      startStep: async () => ({ state: 'failed', reason: 'unused' }),
      notify: (message) => notices.push(message),
      quiet: () => true,
      now: () => new Date('2026-12-20T12:00:00.000Z'),
    });
    await supervisor.tick();
    const wait1 = supervisor.status().find((s) => s.queue === 1)!.wait ?? '';
    assert.ok(!wait1.includes(X), wait1);
    assert.match(wait1, /\[redacted\]/);
    assert.ok(notices.length > 0, 'stuck queue notice sent with log tail');
    assert.ok(!notices.join('\n').includes(X), notices.join('\n'));
    assert.match(notices.join('\n'), /\[redacted\]/);

    // Stored rows stay untouched.
    assert.equal(cell(store, 'SELECT reason FROM queue_jobs WHERE job_id = ?', 'job-old-1'), rawJobReason);
    assert.equal(cell(store, 'SELECT reason FROM queue_jobs WHERE job_id = ?', 'job-old-2'), rawJobReason);
    assert.equal(cell(store, 'SELECT reason FROM queue_grants WHERE queue = 1 AND batch = 2'), rawGrantReason);
    assert.equal(cell(store, 'SELECT reason FROM queue_standing WHERE id = ?', 'st-1'), rawStandingReason);
    assert.equal(
      cell(store, 'SELECT note FROM queue_steps WHERE queue = 1 AND batch = 1 AND step = ?', step),
      rawStepNote,
    );
    assert.equal(cell(store, 'SELECT report FROM queue_closings WHERE queue = 1 AND batch = 1'), rawReport);
    assert.equal(cell(store, 'SELECT reasons FROM queue_stuck WHERE queue = 3'), rawStuckJson);
    assert.equal(cell(store, 'SELECT reason FROM queue_late_sweeps WHERE step = ?', step), rawLateReason);
  });
});
