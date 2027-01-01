// F-256-T18, F-192-T06: an update waits while a lander or a review is at work, no new one starts meanwhile, and what an
// update cut short is not said to be stuck. Invented data; the lander is a program that only waits.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { activeDrain, clearDrain, requestDrain } from '../src/eva-jobs.ts';
import { Lander } from '../src/lander.ts';
import { processSays } from '../src/lander-leftover.ts';
import { LandingRounds, ROUND_LIMIT_MS } from '../src/landing-rounds.ts';
import { PrReviews, REVIEW_LIMIT_MS } from '../src/pr-reviews.ts';
import { drainForUpdate, type DrainWait } from '../src/update-drain.ts';

const HEAD = 'a'.repeat(40);
function base() {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-drain-'));
  const open = () => new DatabaseSync(join(dir, 'nerv.db'));
  const db = open();
  return { dir, open, db, done: () => (db.close(), rmSync(dir, { recursive: true, force: true })) };
}

test('F-256-T18: an update waits for a review at work, and one whose reader is long gone holds nothing', async () => {
  const w = base();
  try {
    const reviews = new PrReviews(w.db);
    const begin = (pr: number, at: Date) => {
      const { id } = reviews.ask({ repo: 'alpha', pr, head: HEAD, base: 'main', class: 'design', builders: ['x'] }, at);
      reviews.begins(id, { reader: `r${pr}`, model: 'm', why: 'w' }, at);
      return id;
    };
    begin(1, new Date(Date.now() - 2 * REVIEW_LIMIT_MS));
    const id = begin(2, new Date());
    const waits: DrainWait[] = [];
    const drained = await drainForUpdate({
      open: w.open,
      onWait: (x) => waits.push(x),
      sleep: async () => void reviews.says(id, 'r2', { verdict: 'APPROVE', findings: [], tokens: 1 }, new Date()),
    });
    assert.deepEqual(
      waits.map((x) => x.jobs),
      [['the review of alpha#2']],
    );
    assert.equal(drained.ok, true);
  } finally {
    w.done();
  }
});

test(
  'F-256-T18: an update waits for a lander, also one that began long ago',
  { skip: process.platform === 'win32' },
  async () => {
    const w = base();
    const tool = join(w.dir, 'tool.mjs');
    writeFileSync(tool, "console.log('ready'); setInterval(() => {}, 1000);");
    const child = spawn(process.execPath, [tool], { stdio: ['ignore', 'pipe', 'ignore'] });
    const gone = new Promise((end) => child.once('close', end));
    try {
      await new Promise((ready) => child.stdout.once('data', ready));
      const rounds = new LandingRounds(w.db);
      const born = processSays(child.pid!)!.born;
      rounds.runBegan(
        'alpha',
        { pid: child.pid!, born, prs: [1], limitMs: 4 * 3_600_000 },
        new Date(Date.now() - 3_600_000),
      );
      const waits: DrainWait[] = [];
      const drained = await drainForUpdate({
        open: w.open,
        onWait: (x) => waits.push(x),
        sleep: async () => {
          child.kill('SIGKILL');
          await gone;
        },
      });
      assert.deepEqual(
        waits.map((x) => x.jobs),
        [['the lander of alpha']],
      );
      assert.ok(Date.parse(waits[0]!.until) > Date.now(), 'it is waited for, not given up at once');
      assert.equal(drained.ok, true);
    } finally {
      child.kill('SIGKILL');
      w.done();
    }
  },
);

test('F-256-T18: while an update waits no lander starts; its pull request goes on after', async () => {
  const w = base();
  const path = process.env.PATH;
  mkdirSync(join(w.dir, 'bin'));
  for (const name of ['gh', 'gh.cmd']) {
    writeFileSync(join(w.dir, 'bin', name), '');
    chmodSync(join(w.dir, 'bin', name), 0o755);
  }
  process.env.PATH = join(w.dir, 'bin') + delimiter + path;
  const tool = join(w.dir, 'tool.mjs');
  writeFileSync(tool, 'process.exit(0);');
  const lander = new Lander({
    db: w.db,
    checkout: () => w.dir,
    notify: () => undefined,
    readPr: () => ({ state: 'MERGED', headRefOid: HEAD, statusCheckRollup: [] }),
    tool,
    updateWaits: () => activeDrain(w.db) !== undefined,
    retryMs: 20,
  });
  try {
    requestDrain(w.db, 'update');
    lander.request({ repo: 'alpha', pr: 1, head: HEAD }, 'one', 'auto');
    await new Promise((later) => setTimeout(later, 100));
    assert.equal(lander.rows()[0]!.state, 'waiting');
    clearDrain(w.db);
    for (let i = 0; i < 200 && ['waiting', 'running'].includes(lander.rows()[0]!.state); i++)
      await new Promise((later) => setTimeout(later, 25));
    assert.equal(lander.rows()[0]!.state, 'merged');
  } finally {
    lander.stop();
    process.env.PATH = path;
    w.done();
  }
});

test('B-661-T02: an update that waits gets its turn between two trains of the lander; the rest land after it', async () => {
  const w = base();
  const path = process.env.PATH;
  mkdirSync(join(w.dir, 'bin'));
  for (const name of ['gh', 'gh.cmd']) {
    writeFileSync(join(w.dir, 'bin', name), '');
    chmodSync(join(w.dir, 'bin', name), 0o755);
  }
  process.env.PATH = join(w.dir, 'bin') + delimiter + path;
  const tool = join(w.dir, 'tool.mjs');
  const log = join(w.dir, 'runs.log');
  // The tool lands the PRs it is given after a short while, and writes down which ones it was given.
  writeFileSync(
    tool,
    `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).filter((a) => /^\\d+$/.test(a)).join(',') + '\\n');
setTimeout(() => process.exit(0), 300);`,
  );
  const runs = () =>
    existsSync(log)
      ? readFileSync(log, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split(',').length)
      : [];
  let refused = 0;
  const lander = new Lander({
    db: w.db,
    checkout: () => w.dir,
    notify: () => undefined,
    readPr: () => ({ state: 'MERGED', headRefOid: HEAD, statusCheckRollup: [] }),
    tool,
    updateWaits: () => {
      const waits = activeDrain(w.db) !== undefined;
      if (waits) refused++;
      return waits;
    },
    retryMs: 20,
  });
  const pause = (ms: number) => new Promise((later) => setTimeout(later, ms));
  try {
    for (let pr = 1; pr <= 11; pr++) lander.request({ repo: 'alpha', pr, head: HEAD }, 'one', 'auto');
    for (let i = 0; i < 200 && !runs().length; i++) await pause(10);
    // an update begins to wait while the first train is in hand
    requestDrain(w.db, 'update');
    // the lander is asked to start again and refused, more than once, while the update waits
    for (let i = 0; i < 400 && refused < 3; i++) await pause(10);
    assert.ok(refused >= 3, 'the lander asked to start again');
    assert.deepEqual(runs(), [5], 'the train in hand is finished and no other starts');
    assert.equal(lander.rows().filter((r) => r.state === 'waiting').length, 6, 'the rest wait for the update');
    clearDrain(w.db);
    for (let i = 0; i < 400 && lander.rows().some((r) => ['waiting', 'running'].includes(r.state)); i++)
      await pause(25);
    assert.ok(
      lander.rows().every((r) => r.state === 'merged'),
      'and land after it',
    );
  } finally {
    lander.stop();
    process.env.PATH = path;
    w.done();
  }
});

test('F-192-T06: a round that an update cut short is not stuck: NERV says so at its start and looks again', () => {
  const w = base();
  try {
    const lander = new Lander({ db: w.db, checkout: () => w.dir, notify: () => undefined });
    const rounds = new LandingRounds(w.db);
    rounds.begin('alpha', new Date(Date.now() - 2 * ROUND_LIMIT_MS));
    assert.equal(rounds.view()[0]!.state, 'stuck');
    lander.resume();
    lander.stop();
    const view = rounds.view()[0]!;
    assert.equal(view.state, 'unread', 'and it is no round that ended well');
    assert.match(view.why!, /NERV stopped during its round/);
  } finally {
    w.done();
  }
});
