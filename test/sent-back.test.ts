// F-241-T08: a PR sent back, from gh's PR list through the Landing zone's reader to the River's return line and the
// landing board: who asked, on which head, the first finding in one plain sentence, and who fixes it. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { landingBoard } from '../src/landing-board.ts';
import { LandingZoneReader, type LandingZoneView } from '../src/landing-zone.ts';
import { firstFinding, prSentBack } from '../src/queue-land.ts';
import { riverReturns, type ReturnBatch, type ReturnStep } from '../src/river-returns.ts';
// @ts-expect-error a plain ES module tool without types
import { buildComment } from '../tools/post-review.mjs';
import { messages } from '../web/src/i18n.ts';

const HEAD = 'b'.repeat(40);
const OLD = 'a'.repeat(40);
const FINDING = 'The menu closes before the answer comes.';
const say = (verdict: string, over: { head?: string; by?: string; findings?: string } = {}) => ({
  author: { login: 'someone' },
  authorAssociation: over.by ?? 'OWNER',
  body: buildComment({
    verdict,
    head: over.head ?? HEAD,
    kind: 'design',
    findings: over.findings ?? `Changes needed, two blockers.\n1. ${FINDING} It should wait.\n2. Another.`,
  }),
});
const pr = (extra: Record<string, unknown> = {}) => ({
  number: 17,
  title: 'Invented 17',
  state: 'OPEN',
  isDraft: true,
  isCrossRepository: false,
  mergeable: 'MERGEABLE',
  mergeStateStatus: 'BLOCKED',
  headRefOid: HEAD,
  headRefName: 'coding/job-17',
  mergedAt: null,
  createdAt: '2030-01-07T08:00:00Z',
  statusCheckRollup: [{ name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' }],
  reviewDecision: '',
  comments: [],
  ...extra,
});
const read = async (row: object, held: number[] = [17]) => {
  const calls: string[][] = [];
  const reader = new LandingZoneReader(
    (args) => {
      calls.push(args);
      return JSON.stringify([row]);
    },
    () => Date.parse('2030-01-07T09:00:00Z'),
    () => ({ prs: held, since: '2030-01-07T08:30:00Z' }),
  );
  const view = await reader.read({ allowlist: () => ['beta'], solution: async () => ['beta'] });
  assert.equal(view.state, 'ready');
  return { view: view as Extract<LandingZoneView, { state: 'ready' }>, calls };
};
const step = { id: 'beta:F-001-T01', done: false, skipped: false, pr: null };
const batch = (over: Partial<ReturnBatch['steps'][number]> = {}): ReturnBatch[] => [
  { id: 'q3-b1', steps: [{ ...step, ...over }] },
];
const known: ReturnStep[] = [{ id: step.id, prs: [17], busy: false }];
const link = (to: string | null, reason: string | null = FINDING) => [
  { kind: 'sent-back', repo: 'beta', pr: 17, to, reason },
];
// F-238-T08: somebody works on it where no batch drawn has it.
const outside = link(null).map((l) => ({ ...l, outside: true }));
const lines = async (row: object, batches = batch(), steps: ReturnStep[] | null = known) => {
  const { view } = await read(row);
  return riverReturns(view.trains, view.prs, batches, [], steps);
};

describe('F-241-T08 a PR sent back, from the reader to the River', () => {
  it('goes to the batch that has its step, with the first finding, in the one gh call the zone already makes', async () => {
    const { view, calls } = await read(pr({ comments: [say('CHANGES')] }));
    assert.deepEqual(riverReturns(view.trains, view.prs, batch(), [], known), link('q3-b1'));
    assert.equal(calls.length, 1);
    assert.ok(!JSON.stringify(view).includes('Another'), 'the comments themselves stay here');
  });
  it('an approval after it, or a newer head, ends it; the newest verdict on the head counts', async () => {
    assert.deepEqual(await lines(pr({ comments: [say('CHANGES'), say('APPROVE')] })), []);
    assert.deepEqual(await lines(pr({ comments: [say('CHANGES', { head: OLD })] })), []);
    assert.deepEqual(await lines(pr({ comments: [say('APPROVE', { head: OLD }), say('CHANGES')] })), link('q3-b1'));
    assert.deepEqual(await lines(pr({ state: 'MERGED', comments: [say('CHANGES')] })), []);
  });
  it('only the repository’s own account is heard', async () => {
    for (const by of ['NONE', 'CONTRIBUTOR', 'COLLABORATOR', 'MEMBER'])
      assert.deepEqual(await lines(pr({ comments: [say('CHANGES', { by })] })), [], by);
    assert.deepEqual(await lines(pr({ comments: [say('CHANGES'), say('APPROVE', { by: 'NONE' })] })), link('q3-b1'));
  });
  it('GitHub’s own review asks for changes too, with no reason; an approval on the head ends it', async () => {
    const reviewDecision = 'CHANGES_REQUESTED';
    assert.deepEqual(await lines(pr({ reviewDecision })), link('q3-b1', null));
    assert.deepEqual(await lines(pr({ reviewDecision, comments: [say('APPROVE')] })), []);
  });
  it('a list cut at 100 comments may miss the newest verdict: it says nothing from them', async () => {
    const comments = [say('CHANGES'), ...Array.from({ length: 99 }, () => ({ body: 'x', authorAssociation: 'NONE' }))];
    assert.deepEqual(await lines(pr({ comments })), []);
  });
  it('comments too large or too slow to read do not take the zone down: the list is read without them', async () => {
    const tooMuch = [
      Object.assign(new Error('stdout maxBuffer length exceeded'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }),
      Object.assign(new Error('Command failed'), { killed: true, signal: 'SIGTERM' }),
    ];
    for (const error of tooMuch) {
      const asked: string[] = [];
      const reader = new LandingZoneReader(
        (args) => {
          const fields = args[args.indexOf('--json') + 1]!;
          asked.push(`${args[1]} ${fields.split(',').includes('comments')}`);
          if (fields.split(',').includes('comments')) throw error;
          const { comments: _, ...row } = pr({ number: args[1] === 'view' ? 9 : 17 });
          return JSON.stringify(args[1] === 'view' ? row : [row]);
        },
        () => Date.parse('2030-01-07T09:00:00Z'),
        () => null,
      );
      const repos = { allowlist: () => ['beta'], solution: async () => ['beta'] };
      const view = await reader.read(repos, [{ repo: 'beta', pr: 9 }]);
      assert.deepEqual(view.state === 'ready' && view.prs.map((p) => [p.number, p.sentBack]), [
        [17, undefined],
        [9, undefined],
      ]);
      assert.deepEqual(asked, ['list true', 'list false', 'view true', 'view false']);
    }
  });
  it('nobody is on it only when its step is known, free and in no batch, and everything was read', async () => {
    const row = pr({ comments: [say('CHANGES')] });
    for (const batches of [[], batch({ done: true, pr: 17 }), batch({ skipped: true })])
      assert.deepEqual(await lines(row, batches), link(null));
    const forecast = [{ ...batch()[0]!, planned: true }];
    assert.deepEqual(await lines(row, forecast), link(null), 'a batch only forecast does not have it now');
    assert.deepEqual(await lines(row, [], []), [], 'its step is not known');
    assert.deepEqual(await lines(row, [], null), [], 'not all was read');
    assert.deepEqual(await lines(row, [], [{ ...known[0]!, busy: true }]), outside, 'fixed outside the queues');
    assert.deepEqual(await lines(row, [], [{ ...known[0]!, id: 'alpha:F-001-T01' }]), [], 'another repository');
  });
  it('a running job on the PR has it: its batch, or outside the queues when none has it', async () => {
    const { view } = await read(pr({ comments: [say('CHANGES')] }));
    const job = { repoId: 'beta', state: 'running', stepId: 'F-001-T01', pr: 17 };
    const go = (batches: ReturnBatch[], j: typeof job) => riverReturns([], view.prs, batches, [j], known);
    assert.deepEqual(go(batch({ done: true }), job), link('q3-b1'));
    assert.deepEqual(go([], job), outside);
    assert.deepEqual(go([], { ...job, state: 'completed' }), link(null));
  });
  it('the lander card shows it as sent back, held or not, and does not count it among those to land', async () => {
    const row = pr({ isDraft: false, comments: [say('CHANGES')] });
    for (const held of [[17], []]) {
      const [card] = landingBoard((await read(row, held)).view, [], messages.en);
      assert.deepEqual(
        card!.waiting.map((w) => [w.number, w.why, w.state]),
        [[17, 'changes requested', 'sent-back']],
      );
      assert.equal(card!.noTrainReason, messages.en.rvLbNoTrainNone);
    }
  });
});

describe('F-241-T08 the first finding, as one plain sentence', () => {
  const of = (findings: string) => firstFinding(say('CHANGES', { findings }).body);
  it('is the first numbered or dashed one, else the first sentence after the verdict in words', () => {
    assert.equal(of('Changes needed.\n\n- First thing.\n- Second.'), 'First thing.');
    assert.equal(of('Changes needed, one blocker. The list is empty at 390 px. More.'), 'The list is empty at 390 px.');
    assert.equal(of('Changes needed: the title is cut. Also: more.'), 'the title is cut.');
    assert.equal(of('The list\nis empty. More.'), 'The list is empty.');
  });
  it('says none when there is none', () => {
    for (const none of ['', 'Changes needed.', '```\ncode only\n```']) assert.equal(of(none), null, none);
  });
  it('has no Markdown, HTML, line break or hidden character', () => {
    assert.equal(
      of('1. **`src/a.ts:3`** sends [the page](https://example.test/x) to <b>all</b>,\n   see `/api/<id>`.\u202e'),
      'src/a.ts:3 sends the page to all, see /api/‹id›.',
    );
    assert.ok(!/[<\n]/.test(of('1. A <img src=x onerror=alert(1) and <script>y</script> stay.')!));
    // CodeQL on #2462: a marker put together again from two halves once the middle is taken out.
    for (const split of [
      '<scr<script>ipt>alert(1)</scr</script>ipt>',
      '<!<!---- x -->-- y -->',
      '<<b>img src=x onerror=y>',
    ]) {
      const said = of(`1. A ${split} stays.`)!;
      assert.ok(!said.includes('<'), said);
    }
  });
  it('does not end at an abbreviation, nor cut an emoji in two', () => {
    assert.equal(of('1. The list, e.g. `Open`, is empty. More.'), 'The list, e.g. Open, is empty.');
    assert.doesNotMatch(of(`1. ${'x'.repeat(198)}🧱🧱🧱`)!, /\p{Cs}/u);
  });
  it('reads a very long comment in a moment, and no piece of a secret where it stops', () => {
    const n = 60_000;
    for (const long of [
      '[',
      '![',
      '\n\n<a \n\n\n',
      '<a ',
      '`',
      '*',
      '"token',
      'TOKEN',
      '\n',
      '1. x\n \n',
      '- a\n',
      '(e.g. ',
    ].map((x) => x.repeat(n / x.length)))
      for (const findings of [long, `1. The list is empty.${long}`]) {
        const at = performance.now();
        prSentBack(pr({ comments: [say('CHANGES', { findings })] }));
        const ms = performance.now() - at;
        assert.ok(ms < 1000, `${JSON.stringify(long.slice(0, 9))}: ${Math.round(ms)} ms`);
      }
    const quoted = `{"password": "blue ${'horse '.repeat(20)}battery"}`;
    for (let pad = 3700; pad < 4000; pad++)
      assert.ok(!/blue|horse/.test(of(`${'\u200b'.repeat(pad)}1. The log says ${quoted}`) ?? ''), String(pad));
    const secret = 'ghp_' + 'a1'.repeat(18);
    for (let pad = 3700; pad < 4000; pad++)
      assert.ok(!/ghp_/.test(of(`${' '.repeat(pad)}x\n1. The log says ${secret}`) ?? ''), String(pad));
  });
  it('hides a secret before it cuts, at 200 characters', () => {
    const secret = 'ghp_' + 'a1'.repeat(18);
    assert.equal(of(`1. The log prints **${secret}** in full.`), 'The log prints [redacted] in full.');
    const long = of(`1. ${'word '.repeat(37)}${secret} ends here.`)!;
    assert.ok(long.length <= 200 && long.endsWith('…') && !long.includes('ghp_'), long);
  });
});
