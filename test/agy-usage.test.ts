/**
 * B-439-T09, B-492-T01: Antigravity's limits read from `agy usage --json`: Gemini's 5-hour and weekly window for the
 * header's rings and the queues, the Claude and GPT group beside them. A fake agy and invented numbers only.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { AGY_USAGE_FILE, askAgy, parseAgyUsage, readAgyUsage, startAgyUsage, type AgyUsage } from '../src/agy-usage.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { usageView, type UsageView } from '../src/usage-allowance.ts';

const NOW = new Date('2030-01-08T10:00:00.000Z');
const bucket = (id: string, window: string, remaining?: unknown, reset?: unknown) => ({
  id,
  name: 'Invented limit',
  description: 'invented words for someone@example.com',
  window,
  ...(remaining === undefined ? {} : { remaining_fraction: remaining }),
  ...(reset === undefined ? {} : { reset_time: reset }),
});
const GEMINI = [
  bucket('gemini-weekly', 'weekly', 0.6, '2030-01-12T08:00:00Z'),
  bucket('gemini-5h', '5h', 0.9, '2030-01-08T13:00:00Z'),
];
const OTHERS = [bucket('3p-weekly', 'weekly', 1), bucket('3p-5h', '5h', 0.75)];
const reply = (gemini: unknown[] | undefined, others: unknown[] | undefined = OTHERS, status = 'SUCCESS') =>
  JSON.stringify({
    status,
    response: 'invented words for someone@example.com',
    num_turns: 0,
    command: {
      name: 'usage',
      data: {
        groups: [
          { name: 'Gemini Models', ...(gemini ? { buckets: gemini } : {}) },
          { name: 'Claude and GPT models', ...(others ? { buckets: others } : {}) },
        ],
      },
    },
  });

describe('parseAgyUsage', () => {
  it('reads both groups: the share used, the window and the reset, and nothing else', () => {
    assert.deepEqual(parseAgyUsage(reply(GEMINI), NOW), {
      state: 'ok',
      snapshots: [
        {
          provider: 'antigravity',
          observedAt: NOW.toISOString(),
          buckets: [
            { bucket: 'gemini-5h', usedPercent: 10, windowMinutes: 300, resetsAt: '2030-01-08T13:00:00Z' },
            { bucket: 'gemini-weekly', usedPercent: 40, windowMinutes: 10080, resetsAt: '2030-01-12T08:00:00Z' },
          ],
        },
        {
          provider: 'antigravity-others',
          observedAt: NOW.toISOString(),
          buckets: [
            { bucket: '3p-5h', usedPercent: 25, windowMinutes: 300, resetsAt: null },
            { bucket: '3p-weekly', usedPercent: 0, windowMinutes: 10080, resetsAt: null },
          ],
        },
      ],
    });
  });

  it('a window is full only when nothing remains', () => {
    const used = (left: number) =>
      parseAgyUsage(reply([bucket('gemini-5h', '5h', left)]), NOW).snapshots[0]!.buckets[0]!.usedPercent;
    assert.equal(used(0), 100);
    assert.equal(used(0.00001), 99.99);
  });

  it('a window without a share is left out; with no Gemini share at all it is no-share', () => {
    const half = parseAgyUsage(reply([bucket('gemini-weekly', 'weekly'), GEMINI[1]]), NOW);
    assert.deepEqual(
      half.snapshots[0]!.buckets.map((b) => b.bucket),
      ['gemini-5h'],
    );
    const none = parseAgyUsage(reply([bucket('gemini-weekly', 'weekly'), bucket('gemini-5h', '5h')], undefined), NOW);
    assert.equal(none.state, 'no-share');
    assert.ok(!none.snapshots.some((s) => s.provider === 'antigravity'));
  });

  it('groups without buckets are no-share', () => {
    assert.deepEqual(parseAgyUsage(reply(undefined, []), NOW), { state: 'no-share', snapshots: [] });
  });

  it('a reset agy does not name is null', () => {
    assert.equal(parseAgyUsage(reply([bucket('gemini-5h', '5h', 0.5)]), NOW).snapshots[0]!.buckets[0]!.resetsAt, null);
  });

  it('garbage, a share or a reset that cannot be, and another shape are failed, never a number', () => {
    for (const text of [
      '',
      'not json',
      '[]',
      'null',
      '{"status":"SUCCESS"}',
      reply([bucket('gemini-5h', '5h', 1.2)]),
      reply([bucket('gemini-5h', '5h', '0.5')]),
      reply([bucket('gemini-5h', '5h', 0.5, 'tomorrow')]),
      reply([bucket('gemini-5h', '5h', 0.5), bucket('gemini-5h', '5h', 0.4)]),
      reply([null]),
      reply(GEMINI, OTHERS, 'ERROR'),
    ])
      assert.deepEqual(parseAgyUsage(text, NOW), { state: 'failed', snapshots: [] }, text);
  });

  it('an error that asks to sign in is signed-out', () => {
    const text = JSON.stringify({ status: 'ERROR', error: 'Invented: please sign in to continue' });
    assert.equal(parseAgyUsage(text, NOW).state, 'signed-out');
  });
});

describe('askAgy and startAgyUsage', { skip: process.platform === 'win32' }, () => {
  let dir: string;
  let bin: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'nerv-agy-'));
    bin = join(dir, 'bin');
    mkdirSync(bin);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  /** An agy that notes its arguments, then runs `body`. */
  const fake = (body: string) =>
    writeFileSync(
      join(bin, 'agy'),
      `#!${process.execPath}\nconst fs = require('node:fs');\nfs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, process.argv.slice(2).join(' ') + '\\n');\n${body}\n`,
      { mode: 0o755 },
    );
  const says = (text: string) => fake(`process.stdout.write(${JSON.stringify(text)});`);
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n');
  // Found in a tool folder and not on PATH, as under the service manager's bare PATH.
  const ask = (timeoutMs = 20_000) => askAgy({ env: { PATH: '/usr/bin:/bin' }, toolDirs: [bin], timeoutMs });

  it('runs only `agy usage --json`, found in the tool folders the coding agents are found in, with stdin closed', async () => {
    fake(`fs.readFileSync(0); process.stdout.write(${JSON.stringify(reply(GEMINI))});`);
    const usage = await ask();
    assert.equal(usage.state, 'ok');
    assert.equal(usage.snapshots.length, 2);
    assert.deepEqual(calls(), ['usage --json']);
  });

  it('gives agy no secret of NERV', async () => {
    fake(`process.stdout.write(process.env.NERV_INVENTED ? 'leak' : ${JSON.stringify(reply(GEMINI))});`);
    const usage = await askAgy({ env: { PATH: '/usr/bin:/bin', NERV_INVENTED: 'x' }, toolDirs: [bin] });
    assert.equal(usage.state, 'ok');
  });

  it('not installed is missing', async () => {
    assert.deepEqual(await ask(), { state: 'missing', snapshots: [] });
  });

  it('one that does not answer in time is stopped and failed', async () => {
    fake('setInterval(() => {}, 1000);');
    const from = Date.now();
    assert.deepEqual(await ask(1500), { state: 'failed', snapshots: [] });
    assert.ok(Date.now() - from < 10_000);
  });

  it('an exit with an error is failed, or signed-out when it says so', async () => {
    fake(`console.error('invented crash'); process.exit(1);`);
    assert.equal((await ask()).state, 'failed');
    fake(`console.error('You are not logged in.'); process.exit(1);`);
    assert.equal((await ask()).state, 'signed-out');
  });

  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await sleep(25);
    assert.ok(ok());
  };

  it('keeps the reading for the pages and the queues, without any other word agy said', async () => {
    says(reply(GEMINI));
    const stop = startAgyUsage(dir, { ask: () => ask() });
    await until(() => readAgyUsage(dir) !== null);
    stop();
    assert.equal(readAgyUsage(dir)!.snapshots[0]!.buckets[0]!.usedPercent, 10);
    assert.doesNotMatch(readFileSync(join(dir, AGY_USAGE_FILE), 'utf8'), /example\.com|nvented/);
  });

  it('never asks twice at once; a failure keeps the last reading with its time, a sign-out drops it', async () => {
    const good = parseAgyUsage(reply(GEMINI), NOW);
    const answers: AgyUsage[] = [
      good,
      { state: 'failed', snapshots: [] },
      { state: 'signed-out', snapshots: [] },
      { state: 'failed', snapshots: [] },
    ];
    const seen: (AgyUsage | null)[] = [];
    let now = 0;
    let most = 0;
    let n = 0;
    const stop = startAgyUsage(dir, {
      everyMs: 5,
      ask: async () => {
        if (n) seen.push(readAgyUsage(dir));
        most = Math.max(most, ++now);
        await sleep(30);
        now--;
        return answers[Math.min(n++, answers.length - 1)]!;
      },
    });
    await until(() => seen.length >= 4);
    stop();
    assert.equal(most, 1);
    assert.deepEqual(seen.slice(0, 4), [
      good,
      { state: 'failed', snapshots: good.snapshots },
      { state: 'signed-out', snapshots: [] },
      { state: 'failed', snapshots: [] },
    ]);
  });

  it('a file that is no reading is none', () => {
    assert.equal(readAgyUsage(dir), null);
    writeFileSync(join(dir, AGY_USAGE_FILE), '{"state":"ok"');
    assert.equal(readAgyUsage(dir), null);
    writeFileSync(join(dir, AGY_USAGE_FILE), '{"state":"invented","snapshots":[]}');
    assert.equal(readAgyUsage(dir), null);
  });
});

describe('the rings', () => {
  const at = NOW.getTime() + 60_000;
  const ready = (agy: AgyUsage | null) => {
    const view = usageView(agy?.snapshots ?? [], at, undefined, undefined, undefined, undefined, agy?.state);
    assert.equal(view.state, 'ready');
    return view as Extract<UsageView, { state: 'ready' }>;
  };

  it('Antigravity has S and W for Gemini, and the Claude and GPT windows beside them, not as a provider', () => {
    const view = ready(parseAgyUsage(reply(GEMINI), NOW));
    assert.deepEqual(
      view.providers.map((p) => p.provider),
      ['antigravity'],
    );
    const p = view.providers[0]!;
    assert.deepEqual(
      p.windows.map((w) => [w.letter, w.usedPercent, w.resetsAt]),
      [
        ['S', 10, '2030-01-08T13:00:00Z'],
        ['W', 40, '2030-01-12T08:00:00Z'],
      ],
    );
    assert.deepEqual(
      p.others!.map((w) => [w.letter, w.usedPercent]),
      [
        ['S', 25],
        ['W', 0],
      ],
    );
    assert.ok(!view.noLimit.some((n) => n.provider === 'antigravity'));
  });

  it('with no reading it says no limit known, and why when NERV knows', () => {
    for (const state of ['missing', 'signed-out', 'no-share', 'failed'] as const)
      assert.deepEqual(ready({ state, snapshots: [] }).noLimit[0], {
        provider: 'antigravity',
        reason: 'unknown',
        why: state,
      });
    assert.deepEqual(ready(null).noLimit[0], { provider: 'antigravity', reason: 'unknown' });
  });

  it('GET /api/usage serves the reading kept in the data home, also with no harness store', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-agy-home-'));
    const store = new Store(':memory:', undefined, { home });
    const token = 'g'.repeat(32);
    const server = makeServer(store, token, { usageStore: join(home, 'none') });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
    try {
      const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
      writeFileSync(
        join(home, AGY_USAGE_FILE),
        JSON.stringify(parseAgyUsage(reply([bucket('gemini-5h', '5h', 0.5, soon(60))]), new Date())),
      );
      const port = (server.address() as { port: number }).port;
      const res = await fetch(`http://127.0.0.1:${port}/api/usage`, { headers: { authorization: 'Bearer ' + token } });
      const body = (await res.json()) as Extract<UsageView, { state: 'ready' }>;
      assert.equal(body.state, 'ready');
      assert.deepEqual(
        body.providers.map((p) => [p.provider, p.windows[0]!.usedPercent]),
        [['antigravity', 50]],
      );
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
    assert.ok(!existsSync(home));
  });
});
