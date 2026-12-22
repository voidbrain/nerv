// B-538-T02: while a repository stays over its open-PR limit the queue asks for the same PR every 10 minutes. The owner
// hears once that the PR waits and once how it ended, also across a restart, and in NERV's quiet hours a message is held
// until they end. The join from the queue's request to the lander's notices, with a stub tool; neutral invented data.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Lander } from '../src/lander.ts';
import { landGreenPrs } from '../src/queue-land.ts';

const dir = mkdtempSync(join(tmpdir(), 'nerv-lander-notices-'));
after(() => rmSync(dir, { recursive: true, force: true }));
// The lander only looks for a gh on its PATH; the stub tool never runs it.
const bin = join(dir, 'bin');
mkdirSync(bin);
for (const name of ['gh', 'gh.cmd']) {
  writeFileSync(join(bin, name), '');
  chmodSync(join(bin, name), 0o755);
}
process.env.PATH = bin + delimiter + process.env.PATH;

const HEAD = 'a'.repeat(40);
const setup = (folder = dir) => {
  const db = new DatabaseSync(':memory:');
  const notices: string[] = [];
  const now = { quiet: false, merged: false, folder };
  const tool = join(dir, 'tool.mjs');
  const pr = {
    number: 7,
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: HEAD,
    baseRefName: 'main',
    headRefName: 'feat/seven',
    reviewDecision: '',
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
  const start = () =>
    new Lander({
      db,
      checkout: () => now.folder,
      notify: (m) => notices.push(m),
      quiet: () => now.quiet,
      quietEveryMs: 20,
      readPr: () => ({ ...pr, state: now.merged ? 'MERGED' : 'OPEN' }),
      tool,
    });
  const service = { lander: start() };
  const verdict = { author: { login: 'voidbrain' }, authorAssociation: 'OWNER' };
  const body = `Review verdict: APPROVE\nhead ${HEAD}\n\nInvented.`;
  /** One pass of the queue, 10 minutes apart in life; the stub lander ends with `code`. */
  const pass = async (code: number, line = 'invented') => {
    writeFileSync(tool, `console.log(${JSON.stringify(line)}); process.exit(${code});`);
    const list = async () => [{ ...pr, comments: [{ ...verdict, body }] }];
    const { started } = await landGreenPrs('alpha', { lander: service.lander, list });
    await service.lander.settled('alpha');
    return started;
  };
  const restart = () => {
    service.lander.stop();
    service.lander = start();
    service.lander.resume();
  };
  /** The owner asks for the landing himself (github.land_pr); the stub lander ends with `code`. */
  const ask = async (prs: number[], code: number, line = 'invented') => {
    writeFileSync(tool, (line ? `console.log(${JSON.stringify(line)}); ` : '') + `process.exit(${code});`);
    for (const n of prs) service.lander.request({ repo: 'alpha', pr: n, head: HEAD }, prs.length > 1 ? 'train' : 'one');
    await service.lander.settled('alpha');
  };
  /** A pass of the queue after someone else merged or closed the PR: it is not in GitHub's open list. */
  const passWithout = () => landGreenPrs('alpha', { lander: service.lander, list: async () => [] });
  return { notices, now, pass, restart, ask, passWithout };
};
const LANDED = 'Lander for alpha landed #7 (exit 0: every PR landed).';
const until = async (done: () => boolean) => {
  for (let i = 0; i < 250 && !done(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('B-538-T02 the owner hears once that a PR waits and once how it ended', () => {
  for (const [code, line] of [
    [1, 'gh failed 10 times in a row'],
    [9, 'train/7 is on the remote'],
  ] as const)
    it(`exit ${code} at every pass is one message, not one per try, also after a restart; then one when it lands`, async () => {
      const { notices, now, pass, restart } = setup();
      assert.deepEqual(await pass(code, line), [7]);
      assert.deepEqual(await pass(code, line), [7]);
      restart();
      assert.deepEqual(await pass(code, line), [7]);
      assert.equal(notices.length, 1, notices.join('\n'));
      now.merged = true;
      await pass(0);
      assert.deepEqual(notices.slice(1), [LANDED]);
    });

  it('a wait that needs the owner (exit 9) is said although a wait NERV retries alone was said before it', async () => {
    const { notices, pass } = setup();
    await pass(1);
    await pass(9, 'train/7 is on the remote');
    await pass(1);
    await pass(9, 'train/7 is on the remote');
    assert.equal(notices.length, 2, notices.join('\n'));
    assert.match(notices[1]!, /Delete that branch/);
  });

  it('a PR its landing sent back is said once, although its wait was said before', async () => {
    const { notices, pass } = setup();
    await pass(1);
    await pass(3, '#7: broke the train; back to its owner');
    assert.equal(notices.length, 2, notices.join('\n'));
    assert.match(notices[1]!, /^Landing alpha#7 .* did not land: .*broke the train/);
  });
});

// Review of f8419f4a: a wait said once must not hide a different one, nor the answer to the owner's own request.
describe('B-538-T02 a wait that needs the owner is never left unsaid', () => {
  it('another leftover branch is said, the same one is not', async () => {
    const { notices, pass } = setup();
    await pass(9, 'train/7 is on the remote');
    await pass(9, 'train/7-8 is on the remote');
    await pass(9, 'train/7-8 is on the remote');
    assert.equal(notices.length, 2, notices.join('\n'));
    assert.match(notices[1]!, /train\/7-8/);
  });

  it('another cause is said: the lander could not start, then a leftover branch', async () => {
    const { notices, now, pass } = setup(join(dir, 'moved-away'));
    await pass(9);
    await pass(9);
    now.folder = dir;
    await pass(9, 'train/7 is on the remote');
    await pass(9, 'train/7 is on the remote');
    assert.equal(notices.length, 2, notices.join('\n'));
    assert.match(notices[0]!, /could not start/);
    assert.match(notices[1]!, /train\/7/);
  });

  for (const code of [1, 9])
    it(`the owner's own request is answered each time (exit ${code})`, async () => {
      const { notices, pass, ask } = setup();
      await pass(code, 'train/7 is on the remote');
      await ask([7], code, 'train/7 is on the remote');
      assert.equal(notices.length, 2, notices.join('\n'));
      await pass(code, 'train/7 is on the remote');
      assert.equal(notices.length, 2, notices.join('\n'));
    });

  it('a lander that printed nothing still gives its exit in words', async () => {
    const { notices, ask } = setup();
    await ask([7], 1, '');
    assert.match(notices[0]!, /GitHub did not answer/);
  });

  it('a wait on another lander names its PRs, so those that join later in the same hold are not the same line', async () => {
    const { notices, ask } = setup();
    await ask([7, 8], 10, 'another lander (PID 42) is landing #5');
    await ask([9, 10], 10, 'another lander (PID 42) is landing #5');
    assert.equal(notices.length, 2, notices.join('\n'));
    assert.match(notices[0]!, /Waiting: #7, #8\.$/);
    assert.match(notices[1]!, /Waiting: #9, #10\.$/);
  });
});

describe('B-538-T02 quiet hours hold the lander messages', () => {
  it('of two waits only the later one is said', async () => {
    const { notices, now, pass } = setup();
    now.quiet = true;
    await pass(1);
    await pass(9, 'train/7 is on the remote');
    now.quiet = false;
    await until(() => notices.length > 0);
    assert.equal(notices.length, 1, notices.join('\n'));
    assert.match(notices[0]!, /exit 9/);
  });

  it('a held wait names only the PRs that still wait', async () => {
    const { notices, now, ask } = setup();
    now.quiet = true;
    await ask([7, 8], 9, 'train/70 is on the remote');
    now.merged = true;
    await ask([7], 0);
    now.quiet = false;
    await until(() => notices.length > 1);
    assert.equal(notices.length, 2, notices.join('\n'));
    assert.match(notices[0]!, /then land #8 again/);
    assert.equal(notices[1], LANDED);
  });

  it('a held wait of a PR merged or closed outside NERV is dropped', async () => {
    const { notices, now, pass, passWithout } = setup();
    now.quiet = true;
    await pass(9, 'train/7 is on the remote');
    await passWithout();
    now.quiet = false;
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(notices, []);
  });

  it('a wait that began in them is said once, when they end', async () => {
    const { notices, now, pass } = setup();
    now.quiet = true;
    await pass(9, 'train/7 is on the remote');
    await pass(9, 'train/7 is on the remote');
    assert.deepEqual(notices, []);
    now.quiet = false;
    await until(() => notices.length > 0);
    assert.equal(notices.length, 1, notices.join('\n'));
    assert.match(notices[0]!, /exit 9/);
  });

  it('a PR that waited and landed in them gives only its end, also when NERV restarts in between', async () => {
    const { notices, now, pass, restart } = setup();
    now.quiet = true;
    await pass(1);
    now.merged = true;
    await pass(0);
    restart();
    assert.deepEqual(notices, []);
    now.quiet = false;
    await until(() => notices.length > 0);
    assert.deepEqual(notices, [LANDED]);
  });
});
