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
import { databasePath } from '../src/config.ts';
import { Store } from '../src/store.ts';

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
  const levels: string[] = [];
  const now = { quiet: false, merged: false, unread: false, folder };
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
      notify: (m, level) => {
        notices.push(m);
        levels.push(level);
      },
      quiet: () => now.quiet,
      quietEveryMs: 20,
      readVerdict: async () => {
        if (now.unread) throw new Error('invented: gh did not answer');
        return { verdict: 'APPROVE', head: HEAD };
      },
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
  const ask = async (prs: number[], code: number, line = 'invented', by: 'owner' | 'queue' = 'owner') => {
    const first = line.startsWith('process.kill') ? `${line}; ` : line ? `console.log(${JSON.stringify(line)}); ` : '';
    writeFileSync(tool, first + `process.exit(${code});`);
    for (const n of prs)
      service.lander.request({ repo: 'alpha', pr: n, head: HEAD }, prs.length > 1 ? 'train' : 'one', by);
    await service.lander.settled('alpha');
  };
  /** A pass of the queue after someone else merged or closed the PR: it is not in GitHub's open list. */
  const passWithout = () => landGreenPrs('alpha', { lander: service.lander, list: async () => [] });
  return { notices, levels, now, pass, restart, ask, passWithout };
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
    await ask([7, 8], 9, 'train/70 is on the remote', 'queue');
    now.merged = true;
    await ask([7], 0, 'invented', 'queue');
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

// The owner's approved list (docs/design/telegram-notice-levels.md) keeps a landing at info; only an answer that needs
// him is important and does not wait for the end of quiet hours.
describe('B-538-T02 the answer to a landing the owner asks for, when it needs him', () => {
  for (const [code, words] of [
    [1, /did not land/],
    [3, /did not land/],
    [9, /Delete that branch/],
  ] as const)
    it(`comes at once in quiet hours, at the level that reaches the phone (exit ${code})`, async () => {
      const { notices, levels, now, pass, ask } = setup();
      now.quiet = true;
      await pass(1);
      assert.deepEqual(notices, []);
      await ask([7], code, 'train/7 is on the remote');
      assert.equal(notices.length, 1, notices.join('\n'));
      assert.match(notices[0]!, words);
      assert.deepEqual(levels, ['important']);
    });

  it('that it landed is info and waits for the end of quiet hours, as any landing', async () => {
    const { notices, levels, now, ask } = setup();
    now.quiet = true;
    now.merged = true;
    await ask([7], 0);
    assert.deepEqual(notices, []);
    now.quiet = false;
    await until(() => notices.length > 0);
    assert.deepEqual(notices, [LANDED]);
    assert.deepEqual(levels, ['info']);
  });

  it('that another lander is busy waits too, and after a restart a failure is still answered at once', async () => {
    const { notices, levels, now, ask, restart } = setup();
    now.quiet = true;
    await ask([7], 10, 'another lander (PID 42) is landing #5');
    assert.deepEqual(notices, []);
    writeFileSync(join(dir, 'tool.mjs'), "console.log('train/7 is on the remote'); process.exit(9);");
    restart();
    await until(() => notices.length > 0);
    assert.equal(notices.length, 1, notices.join('\n'));
    assert.match(notices[0]!, /Delete that branch/);
    assert.deepEqual(levels, ['important']);
  });

  // Review of 13422bd5: the last thing he read was that NERV would try again.
  for (const quiet of [true, false])
    for (const [what, unread] of [
      ['GitHub did not answer', false],
      ['the review verdict could not be read', true],
    ] as const)
      it(`after a wait on another lander: ${what}, ${quiet ? 'in' : 'out of'} quiet hours`, async () => {
        const { notices, levels, now, ask, restart } = setup();
        now.quiet = quiet;
        await ask([7], 10, 'another lander (PID 42) is landing #5');
        writeFileSync(join(dir, 'tool.mjs'), 'process.exit(1);');
        now.unread = unread;
        restart();
        await until(() => notices.some((n) => n.includes('did not land')));
        assert.match(notices.at(-1) ?? '', new RegExp(`did not land: .*${what}`));
        assert.equal(levels.at(-1), 'important');
        assert.equal(notices.length, quiet ? 1 : 2, notices.join('\n'));
      });

  it("the queue's own PR stays said once after a wait on another lander: the queue asks again", async () => {
    const { notices, ask, restart } = setup();
    await ask([7], 10, 'another lander (PID 42) is landing #5', 'queue');
    writeFileSync(join(dir, 'tool.mjs'), 'process.exit(1);');
    restart();
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(notices.length, 1, notices.join('\n'));
  });

  it('a lander stopped by a signal without a word says so', { skip: process.platform === 'win32' }, async () => {
    const { notices, ask } = setup();
    await ask([7], 0, '');
    assert.doesNotMatch(notices[0]!, /every PR landed/);
    const second = setup();
    await second.ask([7], 0, `process.kill(process.pid, 'SIGKILL')`);
    assert.match(second.notices[0]!, /the lander was stopped/);
  });
});

const posix = process.platform === 'win32' ? 'codingRepos takes POSIX paths only' : false;
describe('B-538-T02 the Store gives its lander the quiet hours of config.json', { skip: posix }, () => {
  it("holds the queue's wait in them, answers the owner at once, and says the wait when they end", async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-lander-quiet-'));
    after(() => rmSync(home, { recursive: true, force: true }));
    const at = (ms: number) => new Date(Date.now() + ms).toISOString().slice(11, 16);
    const config = (quietHours?: { from: string; until: string }) =>
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          port: 4317,
          language: 'en',
          timeZone: 'UTC',
          models: {},
          base: { id: 'NERV-01', name: 'NERV-01' },
          codingRepos: [{ id: 'alpha', localPath: dir, defaultBranch: 'main' }],
          watch: { triggers: [], ...(quietHours ? { quietHours } : {}) },
        }),
      );
    config({ from: at(-3_600_000), until: at(3_600_000) });
    const store = new Store(databasePath(home), undefined, { home });
    try {
      const said = () =>
        (store.db.prepare('SELECT message FROM deliveries ORDER BY rowid').all() as { message: string }[]).map(
          (d) => d.message,
        );
      // The fake gh answers nothing, so each PR waits: its review verdict cannot be read.
      const lander = store.lander!;
      lander.request({ repo: 'alpha', pr: 7, head: HEAD }, 'one', 'queue');
      await lander.settled('alpha');
      assert.deepEqual(said(), []);
      lander.request({ repo: 'alpha', pr: 8, head: HEAD }, 'one');
      await lander.settled('alpha');
      assert.equal(said().length, 1, said().join('\n'));
      assert.match(said()[0]!, /alpha#8/);
      config();
      lander.resume();
      assert.equal(said().length, 2, said().join('\n'));
      assert.match(said()[1]!, /alpha#7/);
    } finally {
      store.close();
    }
  });
});
