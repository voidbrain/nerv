// B-538: 🦺 Harness B-206 (#678) lets a PR whose green run was only a selection of the tests land only through a train
// of its own, and with --one, which builds no train, stops with exit 11. NERV's landings must let the tool build that
// train while no other PR joins, and a PR that a landing sent back on its head is not asked for again until its head
// changes. The join from the queue's request to the lander's child, with stub tools; neutral invented data.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { exitWords, Lander } from '../src/lander.ts';
import { mayLandIn } from './fixtures/comment-approvals.ts';
import { landGreenPrs, landGreenText } from '../src/queue-land.ts';

const dir = mkdtempSync(join(tmpdir(), 'nerv-full-run-'));
after(() => rmSync(dir, { recursive: true, force: true }));
// The lander only looks for a gh on its PATH; the stubs never run it.
const bin = join(dir, 'bin');
mkdirSync(bin);
for (const name of ['gh', 'gh.cmd']) {
  writeFileSync(join(bin, name), '');
  chmodSync(join(bin, name), 0o755);
}
process.env.PATH = bin + delimiter + process.env.PATH;

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const runs = join(dir, 'runs');
/** A stub tool that logs its arguments, then runs `body`. */
const tool = (name: string, body: string) => {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(
    file,
    `import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(runs)}, args.join(' ') + '\\n');
${body}`,
  );
  return file;
};
/** gh's PR list: the PR with an APPROVE naming its head. */
const pr7 = (pr: { number: number; headRefOid: string }) => [
  {
    ...pr,
    comments: [
      {
        author: { login: 'voidbrain' },
        authorAssociation: 'OWNER',
        body: `Review verdict: APPROVE\nhead ${pr.headRefOid}\n\nInvented.`,
      },
    ],
  },
];
const setup = (toolFile: string) => {
  writeFileSync(runs, '');
  const pr = {
    number: 7,
    state: 'OPEN',
    isDraft: false,
    isCrossRepository: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    headRefOid: A,
    baseRefName: 'main',
    headRefName: 'feat/seven',
    reviewDecision: '',
    statusCheckRollup: [{ name: 'check', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  };
  const lander = new Lander({
    db: new DatabaseSync(':memory:'),
    checkout: () => dir,
    notify: () => {},
    readPr: () => ({ ...pr, state: readFileSync(runs, 'utf8').includes('merged') ? 'MERGED' : 'OPEN' }),
    tool: toolFile,
  });
  const land = async () => {
    const r = await landGreenPrs('alpha', { lander, list: async () => pr7(pr), mayLand: mayLandIn(pr7(pr)) });
    await lander.settled('alpha');
    return r;
  };
  const asked = () => readFileSync(runs, 'utf8').trim().split('\n').filter(Boolean).length;
  return { pr, lander, land, asked };
};

describe('B-538 a PR whose run was only a selection of the tests', () => {
  it("lands through the tool's own train of one: never --one, and no other PR joins", async () => {
    const { lander, land } = setup(
      tool(
        'needs-train',
        `if (args.includes('--one')) { console.log('#7: it needs one full run before it merges'); process.exit(11); }
if (!args.includes('--no-join')) process.exit(64);
appendFileSync(${JSON.stringify(runs)}, 'merged\\n');`,
      ),
    );
    await land();
    assert.deepEqual(
      lander.rows().map((r) => [r.pr, r.state, r.exit_code]),
      [[7, 'merged', 0]],
    );
  });

  for (const [code, line] of [
    [3, '#7: broke the train; back to its owner'],
    [8, '#7: conflicts with the train (a.txt); left out, back to its owner'],
    [11, '#7: it needs one full run before it merges'],
  ] as const)
    it(`sent back with exit ${code}, it is named with the reason and asked for again only on a new head`, async () => {
      const { pr, land, asked } = setup(
        tool(`exit-${code}`, `console.log(${JSON.stringify(line)}); process.exit(${code});`),
      );
      assert.deepEqual((await land()).started, [7]);
      const again = await land();
      assert.deepEqual(again.started, [], 'the same head is not asked for again');
      assert.equal(asked(), 1, 'no second lander run');
      assert.deepEqual(
        again.failing.map((f) => f.pr),
        [7],
      );
      const said = landGreenText(1, 'alpha', 12, 10, again);
      assert.ok(said.includes(exitWords(code)), said);
      assert.match(said, /until its head changes/);
      assert.doesNotMatch(said, /no PR is green and approved/);
      pr.headRefOid = B;
      assert.deepEqual((await land()).started, [7], 'a new head is asked for');
      assert.equal(asked(), 2);
    });

  // Review of #2399: a leftover train branch (NERV restarted during a train) says nothing about the PR's head.
  it('stopped by a leftover train branch (exit 9), it lands on the same head once that branch is gone', async () => {
    const branch = join(dir, 'leftover');
    writeFileSync(branch, '');
    const { lander, land } = setup(
      tool(
        'exit-9',
        `import { existsSync } from 'node:fs';
if (existsSync(${JSON.stringify(branch)})) { console.log('train/7 is on the remote'); process.exit(9); }
appendFileSync(${JSON.stringify(runs)}, 'merged\\n');`,
      ),
    );
    await land();
    assert.equal(lander.rows()[0]!.exit_code, 9);
    rmSync(branch);
    assert.deepEqual((await land()).started, [7]);
    assert.equal(lander.rows().at(-1)!.state, 'merged');
  });

  // Review of #2399: the PR's own check failed (exit 3) and already runs again when NERV reads the PR.
  it('whose own failed check was running again when NERV looked, it is asked for once it is green', async () => {
    const { pr, lander, land } = setup(tool('exit-3-rerun', "console.log('#7: failed: check'); process.exit(3);"));
    const green = pr.statusCheckRollup;
    const first = await landGreenPrs('alpha', { lander, list: async () => pr7(pr), mayLand: mayLandIn(pr7(pr)) });
    assert.deepEqual(first.started, [7]);
    pr.statusCheckRollup = [{ name: 'check', status: 'IN_PROGRESS', conclusion: '' }];
    await lander.settled('alpha');
    assert.equal(lander.rows()[0]!.state, 'not-ready');
    pr.statusCheckRollup = green;
    assert.deepEqual((await land()).started, [7]);
  });

  it('a run that GitHub did not answer is asked for again on the same head', async () => {
    const { land, asked } = setup(tool('exit-1', 'process.exit(1);'));
    await land();
    assert.deepEqual((await land()).started, [7]);
    assert.equal(asked(), 2);
  });

  it('exit 11 is said in words', () => {
    assert.match(exitWords(11), /full run/);
  });
});
