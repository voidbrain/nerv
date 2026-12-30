// F-191-T11: `autoLand: false` stops every landing that NERV starts, whoever of NERV asks: the lander role, a queue that
// waits on the open-PR limit, a row that waited, and a lander already at work. Only the owner's own Land still lands.
// The lander is a program that waits; no GitHub. Neutral invented data.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { processSays } from '../src/lander-leftover.ts';
import { Lander, type LanderDeps } from '../src/lander.ts';
import { LandingRounds } from '../src/landing-rounds.ts';
import { landGreenPrs, landGreenText } from '../src/queue-land.ts';

const dir = mkdtempSync(join(tmpdir(), 'nerv-lander-off-'));
const path = process.env.PATH;
after(() => {
  process.env.PATH = path;
  rmSync(dir, { recursive: true, force: true });
});
mkdirSync(join(dir, 'bin'));
for (const name of ['gh', 'gh.cmd']) {
  writeFileSync(join(dir, 'bin', name), '');
  chmodSync(join(dir, 'bin', name), 0o755);
}
process.env.PATH = join(dir, 'bin') + delimiter + path;
const HEAD = 'a'.repeat(40);

let tools = 0;
function world(script: string, more: Partial<LanderDeps> = {}) {
  const tool = join(dir, `tool-${++tools}.mjs`);
  writeFileSync(tool, script);
  const state = { on: true, said: [] as string[] };
  const lander = new Lander({
    db: new DatabaseSync(':memory:'),
    checkout: () => dir,
    notify: (m) => void state.said.push(m),
    readPr: () => ({ state: 'OPEN', headRefOid: HEAD, statusCheckRollup: [] }),
    readVerdict: async () => ({ verdict: 'APPROVE', head: HEAD }),
    autoRefusal: async () => null,
    automatic: () => state.on,
    tool,
    verdictEveryMs: 20,
    ...more,
  });
  const ask = (pr: number, by: 'owner' | 'queue' | 'auto' | 'closing') =>
    lander.request({ repo: 'alpha', pr, head: HEAD }, 'one', by);
  return { lander, state, tool, ask, rows: () => lander.rows().map((r) => [r.pr, r.state, r.reason]) };
}

test('F-191-T11: switched off, nothing that NERV itself asked for starts; the owner’s Land does', async () => {
  const w = world('process.exit(1);');
  w.state.on = false;
  for (const [pr, by] of [
    [1, 'queue'],
    [2, 'auto'],
    [3, 'closing'],
  ] as const) {
    w.ask(pr, by);
    await w.lander.settled('alpha');
    assert.deepEqual(w.rows().at(-1), [pr, 'not-ready', 'automatic landing is off']);
    assert.equal(w.lander.rows().at(-1)!.exit_code, null, 'no lander ran');
  }
  w.ask(4, 'owner');
  await w.lander.settled('alpha');
  assert.equal(w.lander.rows().at(-1)!.exit_code, 1);
});

test(
  'F-191-T11: switched off while a lander works: it is stopped, and what did not land does not wait',
  { timeout: 20_000 },
  async () => {
    const w = world('setInterval(() => {}, 1000);');
    w.ask(1, 'queue');
    w.ask(2, 'closing');
    for (let i = 0; i < 200 && w.lander.rows()[0]!.state !== 'running'; i++)
      await new Promise((r) => setTimeout(r, 20));
    w.state.on = false;
    await w.lander.settled('alpha');
    assert.deepEqual(w.rows(), [
      [1, 'not-ready', 'automatic landing is off'],
      [2, 'not-ready', 'automatic landing is off'],
    ]);
  },
);

test(
  'F-191-T11: switched off, a lander that a crashed NERV left is stopped too; the owner’s own goes on',
  { timeout: 20_000, skip: process.platform === 'win32' },
  async () => {
    for (const by of ['closing', 'owner'] as const) {
      const db = new DatabaseSync(':memory:');
      const w = world("console.log('ready'); setInterval(() => {}, 1000);", { db, retryMs: 20 });
      const old = spawn(process.execPath, [w.tool], { stdio: ['ignore', 'pipe', 'ignore'] });
      const ended = new Promise((done) => old.once('exit', (_code, signal) => done(signal)));
      try {
        await new Promise((ready) => old.stdout.once('data', ready));
        const { born } = processSays(old.pid!)!;
        db.prepare(
          "INSERT INTO landings(repo,pr,head,mode,state,requested,updated,asked_by) VALUES('alpha',9,?,'one','running','x','x',?)",
        ).run(HEAD, by);
        new LandingRounds(db).runBegan('alpha', { pid: old.pid!, born, prs: [9], limitMs: 60 * 60_000 });
        w.lander.resume();
        await new Promise((r) => setTimeout(r, 200));
        assert.equal(old.signalCode, null, 'switched on, it goes on inside its limit');
        w.state.on = false;
        if (by === 'closing') assert.equal(await ended, 'SIGTERM');
        else {
          await new Promise((r) => setTimeout(r, 300));
          assert.equal(old.signalCode, null, 'the switch is not for what the owner asked');
        }
      } finally {
        w.lander.stop();
        old.kill('SIGKILL');
      }
    }
  },
);

test(
  'F-192-T06: a config.json that cannot be read stops nothing and throws out of no timer',
  { timeout: 20_000, skip: process.platform === 'win32' },
  async () => {
    const db = new DatabaseSync(':memory:');
    let refused = 0;
    let broken = true;
    const cannot = () => {
      if (!broken) return;
      refused++;
      throw new Error('config.json cannot be read');
    };
    const w = world("console.log('ready'); setInterval(() => {}, 1000);", {
      db,
      retryMs: 20,
      automatic: () => (cannot(), true),
      checkout: () => (cannot(), dir),
    });
    const old = spawn(process.execPath, [w.tool], { stdio: ['ignore', 'pipe', 'ignore'] });
    try {
      await new Promise((ready) => old.stdout.once('data', ready));
      const { born } = processSays(old.pid!)!;
      new LandingRounds(db).runBegan('alpha', { pid: old.pid!, born, prs: [9], limitMs: 60 * 60_000 });
      w.lander.resume();
      await new Promise((r) => setTimeout(r, 200));
      assert.ok(refused > 2, 'its timer asked again');
      assert.equal(old.signalCode, null);
      // It breaks right after a landing was asked for: that one waits, and goes on by itself.
      writeFileSync(w.tool, 'process.exit(1);');
      broken = false;
      w.ask(1, 'owner');
      broken = true;
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(w.lander.rows()[0]!.state, 'waiting');
      broken = false;
      old.kill('SIGKILL');
      for (let i = 0; i < 200 && w.lander.rows()[0]!.exit_code === null; i++)
        await new Promise((r) => setTimeout(r, 20));
      assert.equal(w.lander.rows()[0]!.exit_code, 1);
    } finally {
      w.lander.stop();
      old.kill('SIGKILL');
    }
  },
);

test('F-191-T11: a queue at its open-PR limit asks for none, and says why', async () => {
  const asked: number[] = [];
  const result = await landGreenPrs('alpha', {
    lander: { rows: () => [], request: (t) => void asked.push(t.pr) },
    automatic: () => false,
    list: async () => assert.fail('nothing is read for it'),
  });
  assert.deepEqual([asked, result.started, result.off], [[], [], true]);
  assert.match(landGreenText(1, 'alpha', 5, 5, result), /automatic landing is off \(config autoLand\)/);
});

test(
  'F-256-T36: a config.json that cannot be read when a lander ends stops nothing: the landing waits for the next run',
  { timeout: 20_000, skip: process.platform === 'win32' },
  async () => {
    let broken = false;
    let refused = 0;
    const w = world('setTimeout(() => process.exit(1), 300);', {
      retryMs: 20,
      language: () => {
        if (!broken) return 'en';
        refused++;
        throw new Error('config.json cannot be read');
      },
    });
    const loose: unknown[] = [];
    const caught = (e: unknown) => void loose.push(e);
    process.on('unhandledRejection', caught);
    try {
      w.ask(1, 'owner');
      for (let i = 0; i < 200 && w.lander.rows()[0]!.state !== 'running'; i++)
        await new Promise((r) => setTimeout(r, 10));
      broken = true;
      for (let i = 0; i < 200 && !refused; i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 50));
      assert.ok(refused, 'its end asked for the language');
      assert.deepEqual(loose, []);
      broken = false;
      for (let i = 0; i < 200 && w.lander.rows()[0]!.exit_code === null; i++)
        await new Promise((r) => setTimeout(r, 20));
      assert.equal(w.lander.rows()[0]!.exit_code, 1, 'it ran again by itself');
    } finally {
      broken = false;
      w.lander.stop();
      process.off('unhandledRejection', caught);
    }
  },
);
