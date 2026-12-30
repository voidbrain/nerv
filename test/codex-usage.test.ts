/**
 * B-439-T10: NERV reads Codex's limits by itself, with the harness's collector: at the start, every 30 minutes and once
 * after each Codex job. A fake codex, invented numbers and throwaway stores only.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { readCodexUsage, startCodexUsage, type CodexUsageRead } from '../src/codex-usage.ts';
import { beginUsage, finishUsage } from '../src/coding-usage.ts';
import { nearlyUsed } from '../src/provider-allowance.ts';
import { readAllowances, usageView, type AllowanceSnapshot } from '../src/usage-allowance.ts';

// The harness's store takes no path through a link, as macOS's temporary folder is, and none on Windows.
const TMP = realpathSync(tmpdir());
const skip = process.platform === 'win32';
const DAY = 24 * 3_600_000;
const until = async (ready: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !ready(); await sleep(20)) assert.ok(Date.now() < end, 'not in time');
};

describe('B-439-T10 one reading of Codex', { skip }, () => {
  let dir: string;
  let store: string;
  // One 30-day window and no weekly one.
  const reset = Math.floor((Date.now() + 20 * DAY) / 1000);
  const limits = { primary: { usedPercent: 11, windowDurationMins: 43_200, resetsAt: reset }, secondary: null };
  /** The fake: `mode` is what it does; each start is a line of `starts`, with its number. */
  const codex = (mode: 'ok' | 'signed-out' | 'hangs' | 'refuses') => {
    writeFileSync(
      join(dir, 'bin', 'codex'),
      `#!${process.execPath}
const { appendFileSync } = require('node:fs');
const args = process.argv.slice(2).join(' ');
appendFileSync(${JSON.stringify(join(dir, 'starts'))}, JSON.stringify({ pid: process.pid, args, env: Object.keys(process.env) }) + '\\n');
if (args === 'login status') process.exit(${mode === 'signed-out' ? 1 : 0});
if (${mode === 'hangs'}) {
  process.on('SIGTERM', () => {});
  // As npm's codex does: the program that works is a child of the one that was started.
  const child = require('node:child_process').spawn('/bin/sleep', ['60']);
  appendFileSync(${JSON.stringify(join(dir, 'starts'))}, JSON.stringify({ pid: child.pid, args: 'child', env: [] }) + '\\n');
  setInterval(() => {}, 1000);
}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id } = JSON.parse(line);
  if (${mode === 'hangs'}) return;
  if (id === 1) console.log(JSON.stringify({ id, result: {} }));
  if (id === 2) console.log(JSON.stringify(${mode === 'refuses'} ? { id, error: { code: -1, message: 'invented' } }
    : { id, result: { rateLimits: ${JSON.stringify(limits)}, rateLimitsByLimitId: { codex: ${JSON.stringify(limits)} } } }));
});
`,
    );
    chmodSync(join(dir, 'bin', 'codex'), 0o755);
  };
  /** Only whole lines: the fake may be between making the file and writing to it. */
  const starts = () =>
    existsSync(join(dir, 'starts'))
      ? readFileSync(join(dir, 'starts'), 'utf8')
          .split('\n')
          .slice(0, -1)
          .map((l) => JSON.parse(l) as { pid: number; args: string; env: string[] })
      : [];
  const alive = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  const read = (more: Partial<CodexUsageRead> = {}) =>
    readCodexUsage({ env: { PATH: join(dir, 'bin'), HOME: dir, INVENTED_TOKEN: 'x' }, toolDirs: [], store, ...more });
  beforeEach(() => {
    dir = mkdtempSync(join(TMP, 'nerv-codex-usage-'));
    mkdirSync(join(dir, 'bin'));
    store = join(dir, 'store');
  });
  afterEach(() => {
    for (const { pid } of starts()) if (alive(pid)) process.kill(pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps the reading in the store the rings and the queues read, and leaves no app server', async () => {
    codex('ok');
    assert.equal(await read(), 'ok');
    const [snapshot] = readAllowances(store);
    assert.deepEqual(
      snapshot!.buckets.find((b) => b.bucket === 'default:primary'),
      {
        bucket: 'default:primary',
        usedPercent: 11,
        windowMinutes: 43_200,
        resetsAt: new Date(reset * 1000).toISOString(),
      },
    );
    assert.deepEqual(
      starts().map((s) => s.args),
      ['login status', 'app-server --listen stdio://'],
      'the login is looked at first; no conversation is started',
    );
    assert.ok(!starts().some((s) => s.env.includes('INVENTED_TOKEN')), 'none of NERV’s own variables');
    await until(() => !starts().some((s) => alive(s.pid)));
  });

  it('starts no app server when codex is missing or signed out', async () => {
    assert.equal(await read(), 'missing');
    codex('signed-out');
    assert.equal(await read(), 'signed-out');
    assert.deepEqual(
      starts().map((s) => s.args),
      ['login status'],
    );
    assert.equal(existsSync(store), false);
  });

  it('an answer that is refused is a failed reading, and writes nothing', async () => {
    codex('refuses');
    assert.equal(await read(), 'failed');
    assert.deepEqual(readdirSync(join(store, 'allowances')), []);
  });

  it('one that never answers is ended with all it started, at the time limit and when NERV stops', async () => {
    codex('hangs');
    assert.equal(await read({ timeoutMs: 2_000 }), 'failed');
    assert.ok(
      starts().some((s) => s.args === 'child'),
      'it was working',
    );
    await until(() => !starts().some((s) => alive(s.pid)));
    rmSync(join(dir, 'starts'));
    const stop = new AbortController();
    const reading = read({ signal: stop.signal });
    await until(() => starts().some((s) => s.args === 'child'));
    stop.abort();
    assert.equal(await reading, 'failed');
    await until(() => !starts().some((s) => alive(s.pid)));
  });
});

describe('B-439-T10 when it is read', () => {
  const dirs: string[] = [];
  let stop: () => void = () => {};
  afterEach(() => {
    stop();
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  /** A job that writes its usage to a throwaway store, and ends. */
  const job = async (agent: 'claude' | 'codex') => {
    const dir = mkdtempSync(join(TMP, 'nerv-codex-job-'));
    dirs.push(dir);
    const begun = await beginUsage(join(dir, 'store'), { runId: 'r1', repository: 'alpha', agent, activity: 'coding' });
    assert.ok(begun);
    await finishUsage(begun, undefined, 'failed');
  };

  it('at the start, then again and again, the next time only after an answer', async () => {
    let [now, most, count] = [0, 0, 0];
    const read = async () => {
      count++;
      most = Math.max(most, ++now);
      await sleep(30);
      now--;
      return 'ok' as const;
    };
    stop = startCodexUsage({ read, everyMs: 5 });
    await until(() => count >= 3);
    assert.equal(most, 1);
    stop();
    const ended = count;
    await sleep(80);
    assert.equal(count, ended);
  });

  it(
    'once after each Codex job, however it ended; jobs that end while it reads are one more reading',
    { skip },
    async () => {
      let count = 0;
      let answer: () => void = () => {};
      const read = () => {
        count++;
        return new Promise<'ok'>((done) => (answer = () => done('ok')));
      };
      stop = startCodexUsage({ read, everyMs: DAY });
      assert.equal(count, 1);
      answer();
      await sleep(10);
      await job('claude');
      assert.equal(count, 1, 'a Claude job spends nothing of Codex');
      await job('codex');
      assert.equal(count, 2);
      await job('codex');
      await job('codex');
      assert.equal(count, 2, 'one at a time');
      answer();
      await until(() => count === 3);
      answer();
      await sleep(30);
      assert.equal(count, 3);
    },
  );

  it('says a reading that failed once, and nothing of a codex that is missing or signed out', async () => {
    const said: string[] = [];
    const error = console.error;
    console.error = (line: string) => void said.push(line);
    try {
      const answers = ['missing', 'signed-out', 'failed', 'failed', 'ok', 'failed'] as const;
      let count = 0;
      stop = startCodexUsage({ read: () => Promise.resolve(answers[count++] ?? 'ok'), everyMs: 1 });
      await until(() => count > answers.length);
    } finally {
      console.error = error;
    }
    assert.equal(said.length, 2);
    assert.match(said[0]!, /Codex/);
  });
});

describe('B-439-T10 an account with one 30-day window and no weekly one', () => {
  const NOW = Date.parse('2030-01-08T09:00:00.000Z');
  const month = (usedPercent: number): AllowanceSnapshot => ({
    provider: 'codex',
    observedAt: new Date(NOW).toISOString(),
    buckets: ['default:primary', 'codex:primary'].map((bucket) => ({
      bucket,
      usedPercent,
      windowMinutes: 43_200,
      resetsAt: new Date(NOW + 15 * DAY).toISOString(),
    })),
  });
  const providers = (usedPercent: number) => {
    const view = usageView([month(usedPercent)], NOW);
    return view.state === 'ready' ? view.providers : [];
  };

  it('is one ring of a month in the bar, current and with its pace', () => {
    const [codex] = providers(11);
    assert.deepEqual(
      codex!.windows.map((w) => [w.letter, w.usedPercent, w.expectedPercent, w.tone, w.stale]),
      [['M', 11, 50, 'ok', false]],
    );
  });

  it('is told as nearly used from 90%', () => {
    assert.equal(nearlyUsed('codex', providers(89), NOW), null);
    assert.equal(nearlyUsed('codex', providers(93), NOW), 93);
  });
});
