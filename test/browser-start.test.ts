// B-631-T03: on a busy runner Chrome sometimes never opens its door, and a whole CI run failed for it. The helper then
// ends that one and starts once more. A stand-in program plays Chrome; no browser runs here.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as any, type TestContext } from 'node:test';
import { startBrowser, stopBrowser } from './fixtures/browser-start.ts';

// No browser test runs on Windows, and a slow start there would be taken for the silent one.
const test = process.platform === 'win32' ? any.skip : any;

/** Writes its pid and profile folder at each start; the first `silent` starts say something and never open the door. */
function standIn(t: TestContext, silent: number, then = 'door') {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-browser-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, 'starts.txt');
  const file = join(dir, 'chrome.mjs');
  writeFileSync(
    file,
    `import { appendFileSync, readFileSync } from 'node:fs';
const profile = process.argv.find((a) => a.startsWith('--user-data-dir=')).slice(16);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ pid: process.pid, profile }) + '\\n');
const n = readFileSync(${JSON.stringify(log)}, 'utf8').trim().split('\\n').length;
if (n <= ${silent}) console.error('start ' + n + ': no bus');
else if (${JSON.stringify(then)} === 'exit') { console.error('no display'); process.exitCode = 7; }
else console.error('DevTools listening on ws://127.0.0.1:9/devtools/browser/' + n);
if (process.exitCode !== 7) setInterval(() => {}, 1000);
`,
  );
  const starts = () =>
    (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []).map(
      (l) => JSON.parse(l) as { pid: number; profile: string },
    );
  return {
    starts,
    run: (waitMs: number) => startBrowser(process.execPath, { before: [file], waitsMs: [waitMs, waitMs] }),
  };
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('B-631-T03: a browser that does not come up in time is ended with its folder, and one more is started', async (t) => {
  const { starts, run } = standIn(t, 1);
  const browser = await run(5000);
  try {
    assert.equal(browser.endpoint, 'ws://127.0.0.1:9/devtools/browser/2');
    const [first, second] = starts();
    assert.equal(starts().length, 2);
    assert.equal(alive(first!.pid), false, 'the silent one has ended');
    assert.equal(existsSync(first!.profile), false, 'and its folder is gone');
    assert.equal(second!.pid, browser.child.pid);
    assert.equal(alive(second!.pid), true);
  } finally {
    await stopBrowser(browser);
  }
  const second = starts()[1]!;
  assert.equal(alive(second.pid), false);
  assert.equal(existsSync(second.profile), false);
});

test('B-631-T03: a second silent start fails with the end of what the browser said; there is no third', async (t) => {
  const { starts, run } = standIn(t, 9);
  await assert.rejects(run(3000), (e: Error) => {
    assert.match(e.message, /Chrome startup timeout, twice/);
    assert.match(e.message, /start 2: no bus/);
    return true;
  });
  assert.equal(starts().length, 2);
  for (const s of starts()) {
    assert.equal(alive(s.pid), false);
    assert.equal(existsSync(s.profile), false);
  }
});

test('B-631-T03: a browser that ends by itself is a failure at once, with its words, and is not started again', async (t) => {
  const { starts, run } = standIn(t, 0, 'exit');
  await assert.rejects(run(20_000), /Chrome exited: 7[\s\S]*no display/);
  assert.equal(starts().length, 1);
  assert.equal(existsSync(starts()[0]!.profile), false);
});

test('B-631-T03: the browser helper starts Chrome this way, before the test that uses the page', () => {
  const helper = readFileSync('test/fixtures/browser.mjs', 'utf8');
  assert.match(helper, /await startBrowser\(/);
  assert.equal(helper.match(/startBrowser\(/g)!.length, 1, 'one place, so a failing page or test starts nothing again');
  assert.doesNotMatch(helper, /spawn\(/);
});

test('B-559-T05: a browser whose test was killed is ended by the next browser test, with its folder', async (t) => {
  const { run } = standIn(t, 0);
  const gone = spawnSync(process.execPath, ['-e', '']).pid;
  const left = (owner: number) => {
    const profile = mkdtempSync(join(tmpdir(), 'nerv-eval-browser-'));
    const wait = ['-e', 'setInterval(() => {}, 1000)', '--', `--nerv-test=${owner}`, `--user-data-dir=${profile}`];
    const child = spawn(process.execPath, wait, { stdio: 'ignore' });
    t.after(() => child.kill('SIGKILL'));
    t.after(() => rmSync(profile, { recursive: true, force: true }));
    return { profile, child, ended: new Promise((done) => child.once('exit', () => done(true))) };
  };
  const orphan = left(gone);
  const working = left(process.pid);
  const browser = await run(5000);
  try {
    assert.equal(await orphan.ended, true);
    assert.equal(existsSync(orphan.profile), false, 'its folder is gone');
    assert.equal(alive(working.child.pid!), true, 'the browser of a test at work stays');
    assert.equal(existsSync(working.profile), true);
  } finally {
    await stopBrowser(browser);
  }
});
