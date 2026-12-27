/**
 * B-439-T09, B-492-T01: Antigravity's limits read from `agy usage --json`: Gemini's 5-hour and weekly window for the
 * header's rings and the queues, the Claude and GPT group beside them. A fake agy and invented numbers only.
 */
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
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

  // Whether agy leaves out a zero is not known, so such a window may be used up.
  it('a window without a share is kept as not known, never dropped or a number', () => {
    const reset = '2030-01-12T08:00:00Z';
    const half = parseAgyUsage(reply([bucket('gemini-weekly', 'weekly', undefined, reset), GEMINI[1]]), NOW);
    assert.equal(half.state, 'ok');
    assert.deepEqual(half.snapshots[0]!.unknown, [{ bucket: 'gemini-weekly', windowMinutes: 10080, resetsAt: reset }]);
    const only = parseAgyUsage(reply([bucket('gemini-weekly', 'weekly', undefined, reset)]), NOW);
    assert.equal(only.state, 'ok');
    assert.deepEqual(only.snapshots[0]!.buckets, []);
    assert.equal(only.snapshots[0]!.unknown!.length, 1);
    assert.equal(
      parseAgyUsage(reply([bucket('gemini-weekly', 'weekly', undefined, 'tomorrow'), GEMINI[1]]), NOW).state,
      'failed',
    );
  });

  it('with no Gemini share and no reset ahead it is no-share', () => {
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
  // The fake agy is a script, so its node may run too. Where there is no sandbox-exec (CI's Linux) a stand-in drops the
  // profile; what the profile refuses is proven on macOS below.
  const hasHostSandbox = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
  const place = () => {
    if (hasHostSandbox) return { mayRun: [process.execPath] };
    const sandboxExec = join(dir, 'sandbox-exec');
    writeFileSync(sandboxExec, '#!/bin/sh\nshift 2\nexec "$@"\n', { mode: 0o755 });
    return { mayRun: [process.execPath], sandboxExec };
  };
  // Found in a tool folder and not on PATH, as under the service manager's bare PATH.
  const ask = (timeoutMs = 20_000, signal?: AbortSignal) =>
    askAgy({ env: { PATH: '/usr/bin:/bin' }, toolDirs: [bin], timeoutMs, ...place(), ...(signal ? { signal } : {}) });
  const gone = (pid: number) => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  };

  it('runs only `agy usage --json`, found in the tool folders the coding agents are found in, with stdin closed', async () => {
    fake(`fs.readFileSync(0); process.stdout.write(${JSON.stringify(reply(GEMINI))});`);
    const usage = await ask();
    assert.equal(usage.state, 'ok');
    assert.equal(usage.snapshots.length, 2);
    assert.deepEqual(calls(), ['usage --json']);
  });

  it('gives agy no secret of NERV, and keeps its updater off', async () => {
    fake(
      `const e = process.env; process.stdout.write(e.NERV_INVENTED || e.AGY_CLI_DISABLE_AUTO_UPDATE !== 'true' ? 'no' : ${JSON.stringify(reply(GEMINI))});`,
    );
    const usage = await askAgy({ env: { PATH: '/usr/bin:/bin', NERV_INVENTED: 'x' }, toolDirs: [bin], ...place() });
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

  // The owner, 2026-12-23: another run of a signed-out agy opened the browser and asked for a code.
  for (const [where, words] of [
    ['stdout', 'Authentication required. Invented words.'],
    ['stderr', 'Open https://accounts.example.com/o/oauth2/auth?invented=1 and paste the authorization code'],
  ] as const)
    it(`a sign-in asked for on ${where} ends agy and what it started at once, as signed-out`, async () => {
      fake(
        `const { spawn } = require('node:child_process');
const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(join(dir, 'pids'))}, process.pid + ' ' + helper.pid);
process.${where}.write(${JSON.stringify(words)});
setInterval(() => {}, 1000);`,
      );
      const from = Date.now();
      assert.deepEqual(await ask(), { state: 'signed-out', snapshots: [] });
      assert.ok(Date.now() - from < 10_000, 'not at the time limit');
      const pids = readFileSync(join(dir, 'pids'), 'utf8').split(' ').map(Number);
      await until(() => pids.every(gone));
    });

  /** A compiled agy that can start itself: `helper` ends by itself after 3 s, whatever a test does. */
  const compiled = (mode: 'shares' | 'escapes' | 'hangs') => {
    const source = join(dir, 'agy.c');
    writeFileSync(
      source,
      `#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>
/* Whole when it is there: a reader never finds it empty. */
static void note(void) {
  FILE *f = fopen(${JSON.stringify(join(dir, 'pid.new'))}, "w"); fprintf(f, "%d", getpid()); fclose(f);
  rename(${JSON.stringify(join(dir, 'pid.new'))}, ${JSON.stringify(join(dir, 'pid'))});
}
int main(int argc, char **argv) {
  if (argc > 1 && !strcmp(argv[1], "helper")) { alarm(3); note(); for (;;) pause(); }
  if (${mode === 'hangs' ? 1 : 0}) { alarm(20); note(); for (;;) pause(); }
  if (fork() == 0) {
    if (${mode === 'escapes' ? 1 : 0}) setsid();
    execl(argv[0], argv[0], "helper", (char *)0);
    _exit(1);
  }
  while (access(${JSON.stringify(join(dir, 'pid'))}, F_OK)) usleep(10000);
  fputs(${JSON.stringify(reply(GEMINI))}, stdout);
  return 0;
}
`,
    );
    execFileSync('cc', ['-o', join(bin, 'agy'), source]);
  };
  const helper = () => Number(readFileSync(join(dir, 'pid'), 'utf8'));

  it('an agy that ended well leaves nothing it started behind', async () => {
    compiled('shares');
    const from = Date.now();
    assert.equal((await ask()).state, 'ok');
    // Its output closes a moment before the system lets go of a killed process's number.
    await until(() => gone(helper()));
    assert.ok(Date.now() - from < 2500, 'not when the helper ends by itself');
  });

  it('answers at the time limit although something still holds its output open', async () => {
    compiled('escapes');
    const from = Date.now();
    assert.equal((await ask(1500)).state, 'ok', 'agy had answered');
    assert.ok(Date.now() - from < 2700);
  });

  it('with no file numbers left it is failed, and the service goes on', () => {
    says(reply(GEMINI));
    const options = JSON.stringify({ env: { PATH: '/usr/bin:/bin' }, toolDirs: [bin], timeoutMs: 1500, ...place() });
    const script = `const { askAgy } = await import(${JSON.stringify(new URL('../src/agy-usage.ts', import.meta.url).href)});
const fs = await import('node:fs');
const held = [];
try { for (;;) held.push(fs.openSync('/dev/null')); } catch {}
const usage = await askAgy(${options});
held.forEach((f) => fs.closeSync(f));
fs.writeFileSync(${JSON.stringify(join(dir, 'state'))}, usage.state);`;
    // The script goes in as input and Node's path in the environment: no path is a word of the shell's (B-305-T04).
    execFileSync('/bin/sh', ['-c', 'ulimit -n 128; exec "$NODE_UNDER_TEST" --input-type=module -'], {
      env: { ...process.env, NODE_UNDER_TEST: process.execPath },
      input: script,
      stdio: 'pipe',
    });
    assert.equal(readFileSync(join(dir, 'state'), 'utf8'), 'failed');
  });

  it('reads a long answer without searching it for a sign-in again on every piece', async () => {
    fake(`process.stdout.write('https://a.'.repeat(24_000));`);
    const from = process.cpuUsage().user;
    assert.equal((await ask()).state, 'failed');
    assert.ok(process.cpuUsage(undefined).user - from < 1_000_000);
  });

  it('an agy left over after NERV was killed is ended at the next start', async () => {
    compiled('hangs');
    const options = JSON.stringify({
      env: { PATH: '/usr/bin:/bin' },
      toolDirs: [bin],
      ...place(),
      runFile: join(dir, 'antigravity-usage.pid'),
    });
    const nerv = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const { askAgy } = await import(${JSON.stringify(new URL('../src/agy-usage.ts', import.meta.url).href)}); await askAgy(${options});`,
      ],
      { stdio: 'ignore' },
    );
    await until(() => existsSync(join(dir, 'pid')) && readFileSync(join(dir, 'pid'), 'utf8') !== '');
    nerv.kill('SIGKILL');
    await sleep(200);
    assert.ok(!gone(helper()), 'it outlives NERV');
    const stop = startAgyUsage(dir, { ask: async () => ({ state: 'failed', snapshots: [] }) });
    await until(() => gone(helper()));
    stop();
  });

  it('one started just before NERV was killed is noted already, so the next start ends it', async () => {
    compiled('hangs');
    const options = JSON.stringify({
      env: { PATH: '/usr/bin:/bin' },
      toolDirs: [bin],
      ...place(),
      runFile: join(dir, 'antigravity-usage.pid'),
    });
    // This NERV is killed the moment it would write anything itself after the start.
    const nerv = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
fs.writeFileSync = () => process.kill(process.pid, 'SIGKILL');
syncBuiltinESMExports();
const { askAgy } = await import(${JSON.stringify(new URL('../src/agy-usage.ts', import.meta.url).href)});
await askAgy(${options});`,
      ],
      { stdio: 'ignore' },
    );
    await until(() => existsSync(join(dir, 'pid')) && readFileSync(join(dir, 'pid'), 'utf8') !== '');
    nerv.kill('SIGKILL');
    await sleep(200);
    assert.ok(!gone(helper()), 'it outlives NERV');
    startAgyUsage(dir, { ask: async () => ({ state: 'failed', snapshots: [] }) })();
    await until(() => gone(helper()));
  });

  it('another program that has the number of an agy left over is not touched', async () => {
    const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { detached: true, stdio: 'ignore' });
    try {
      writeFileSync(
        join(dir, 'antigravity-usage.pid'),
        JSON.stringify({ pid: other.pid, agy: join(bin, 'agy'), started: Date.now() }),
      );
      startAgyUsage(dir, { ask: async () => ({ state: 'failed', snapshots: [] }) })();
      await sleep(200);
      assert.equal(other.exitCode ?? other.signalCode, null);
    } finally {
      other.kill('SIGKILL');
    }
  });

  it('the stop of the service ends an agy still running', async () => {
    fake(`fs.writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid)); setInterval(() => {}, 1000);`);
    const stop = startAgyUsage(dir, { ask: (signal) => ask(20_000, signal) });
    await until(() => existsSync(join(dir, 'pid')) && readFileSync(join(dir, 'pid'), 'utf8') !== '');
    stop();
    await until(() => gone(Number(readFileSync(join(dir, 'pid'), 'utf8'))));
    assert.equal(readAgyUsage(dir), null);
  });

  it('without the sandbox agy is never started', async () => {
    says(reply(GEMINI));
    const usage = await askAgy({ env: { PATH: '/usr/bin:/bin' }, toolDirs: [bin], sandboxExec: join(dir, 'none') });
    assert.deepEqual(usage, { state: 'failed', snapshots: [] });
    assert.ok(!existsSync(join(dir, 'calls')));
  });

  // The targets are invented: with no profile, macOS would only say that no application opens them.
  const TARGET = 'nerv-invented-scheme://nothing';
  const opens = (command: string, args: string[]) =>
    fake(
      `const r = require('node:child_process').spawnSync(${JSON.stringify(command)}, ${JSON.stringify(args)}, { encoding: 'utf8' });
fs.writeFileSync(${JSON.stringify(join(dir, 'opened'))}, JSON.stringify({ code: r.error?.code ?? null, status: r.status }));
process.stdout.write(${JSON.stringify(reply(GEMINI))});`,
    );
  const opened = () =>
    JSON.parse(readFileSync(join(dir, 'opened'), 'utf8')) as { code: string | null; status: number | null };

  it('agy cannot start open, a shell or AppleScript, so no browser opens', { skip: !hasHostSandbox }, async () => {
    for (const [command, args] of [
      ['/usr/bin/open', [TARGET]],
      ['/bin/sh', ['-c', `open ${TARGET}`]],
      ['/usr/bin/osascript', ['-e', `open location "${TARGET}"`]],
    ] as [string, string[]][]) {
      opens(command, args);
      assert.equal((await ask()).state, 'ok');
      assert.equal(opened().code, 'EPERM', command);
    }
  });

  // Proven by hand on 2026-12-23 with this same app: with no profile `open` starts it.
  it('LaunchServices starts nothing, were open to run all the same', { skip: !hasHostSandbox }, async () => {
    const app = join(dir, 'Invented.app', 'Contents');
    const marker = join(dir, 'app-ran');
    mkdirSync(join(app, 'MacOS'), { recursive: true });
    writeFileSync(
      join(app, 'Info.plist'),
      '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>run</string>' +
        '<key>CFBundleIdentifier</key><string>invented.nerv.probe</string><key>CFBundlePackageType</key><string>APPL</string>' +
        '<key>LSUIElement</key><true/></dict></plist>',
    );
    writeFileSync(join(app, 'MacOS', 'run'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    opens('/usr/bin/open', ['-g', join(dir, 'Invented.app')]);
    const mayRun = [process.execPath, '/usr/bin/open'];
    await askAgy({ env: { PATH: '/usr/bin:/bin' }, toolDirs: [bin], mayRun });
    assert.equal(opened().code, null, 'open itself ran');
    assert.notEqual(opened().status, 0);
    await sleep(1500);
    assert.ok(!existsSync(marker));
  });

  const until = async (ok: () => boolean) => {
    for (let i = 0; i < 400 && !ok(); i++) await sleep(25);
    assert.ok(ok());
  };

  it('keeps the reading for the pages and the queues, without any other word agy said', async () => {
    says(reply(GEMINI));
    const stop = startAgyUsage(dir, { ask: (signal) => ask(20_000, signal) });
    await until(() => readAgyUsage(dir) !== null);
    stop();
    assert.equal(readAgyUsage(dir)!.snapshots[0]!.buckets[0]!.usedPercent, 10);
    assert.doesNotMatch(readFileSync(join(dir, AGY_USAGE_FILE), 'utf8'), /example\.com|nvented/);
  });

  it('never asks twice at once; a failure or one sign-out alone keeps the last reading with its time, a second sign-out drops it', async () => {
    const good = parseAgyUsage(reply(GEMINI), NOW);
    const answers: AgyUsage[] = [
      good,
      { state: 'failed', snapshots: [] },
      { state: 'signed-out', snapshots: [] },
      { state: 'signed-out', snapshots: [] },
      { state: 'failed', snapshots: [] },
    ];
    const seen: (AgyUsage | null)[] = [];
    let now = 0;
    let most = 0;
    let n = 0;
    const stop = startAgyUsage(dir, {
      everyMs: 5,
      signedOutMs: 5,
      ask: async () => {
        if (n) seen.push(readAgyUsage(dir));
        most = Math.max(most, ++now);
        await sleep(30);
        now--;
        return answers[Math.min(n++, answers.length - 1)]!;
      },
    });
    await until(() => seen.length >= 5);
    stop();
    assert.equal(most, 1);
    assert.deepEqual(seen.slice(0, 5), [
      good,
      { state: 'failed', snapshots: good.snapshots },
      { state: 'failed', snapshots: good.snapshots },
      { state: 'signed-out', snapshots: [] },
      { state: 'failed', snapshots: [] },
    ]);
  });

  it('signed out twice, it asks again only after a long pause, also when the service starts again', async () => {
    let asked = 0;
    const options = {
      everyMs: 5,
      signedOutMs: 60_000,
      ask: async (): Promise<AgyUsage> => {
        asked++;
        return { state: 'signed-out', snapshots: [] };
      },
    };
    for (let i = 0; i < 2; i++) {
      const stop = startAgyUsage(dir, options);
      await until(() => readAgyUsage(dir) !== null);
      await sleep(100);
      stop();
    }
    assert.equal(asked, 2);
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
      p.others!.windows.map((w) => [w.letter, w.usedPercent]),
      [
        ['S', 25],
        ['W', 0],
      ],
    );
    assert.ok(!view.noLimit.some((n) => n.provider === 'antigravity'));
  });

  it('a window whose share agy did not give is there as not known, until its reset', () => {
    const agy = parseAgyUsage(
      reply(
        [bucket('gemini-5h', '5h', undefined, '2030-01-08T13:00:00Z')],
        [bucket('3p-5h', '5h', undefined, '2030-01-08T13:00:00Z'), bucket('3p-weekly', 'weekly', 0.5)],
      ),
      NOW,
    );
    const p = ready(agy).providers[0]!;
    const unknown = [{ bucket: 'gemini-5h', letter: 'S', windowMinutes: 300, resetsAt: '2030-01-08T13:00:00Z' }];
    assert.deepEqual(p.unknown, unknown);
    assert.equal(p.stale, false);
    assert.equal(p.others!.unknown![0]!.letter, 'S');
    const later = usageView(agy.snapshots, NOW.getTime() + 4 * 3_600_000) as Extract<UsageView, { state: 'ready' }>;
    assert.equal(later.providers[0]!.stale, true);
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
