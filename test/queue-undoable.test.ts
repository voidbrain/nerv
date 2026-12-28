// B-467-T01: a freeze leaves out a step a queue job cannot finish. Of 178 queue jobs (2026-12-16 to 12-19), 28 ended
// with no result because the step needed an owner decision, a browser, live or device check, or a package first. The
// six cases below are shortened from the task files those jobs ran (B-199-T02, B-111-T02, B-270-T02, B-356-T01,
// F-174-T12, B-459-T01); the rest are invented.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { QueueStore } from '../src/queue-store.ts';
import { readTaskTexts, undoableNeed, undoableSteps, UNDOABLE_WORDS, type TaskText } from '../src/queue-undoable.ts';
import type { WorkGraphNode } from '../src/live-index.ts';

const code = (...acceptance: string[]): TaskText => ({ title: 'Invented step', category: 'code', acceptance });

describe('B-467-T01 what a job cannot finish, from the task file', () => {
  it('an open owner question is an owner need', () => {
    assert.equal(undoableNeed(code('🧑 Owner question first: (a) one panel or (b) two?')), 'owner');
  });
  it('an approval only the owner gives is an owner need', () => {
    assert.equal(undoableNeed(code("The job opens the card; the approval is the owner's")), 'owner');
  });
  it('a step waiting for the owner is an owner need; a UI mark for the owner is not', () => {
    assert.equal(undoableNeed(code("An end that waits on the owner's session is a mark of its own")), undefined);
    assert.equal(undoableNeed(code("The step waits for the owner's side-by-side check")), 'owner');
  });
  it('an owner-check, purchase or night-run category is an owner need', () => {
    for (const category of ['owner-check', 'purchase', 'night-run'])
      assert.equal(undoableNeed({ category, acceptance: ['Invented'] }), 'owner');
  });
  it('an answered owner question is not', () => {
    assert.equal(undoableNeed(code('Owner question answered 2030-01-02: (a)', 'Unit tests')), undefined);
  });
  it('B-467-T05: "not answered" and "unanswered" owner questions stay open', () => {
    assert.equal(undoableNeed(code('Owner question not answered yet: (a) or (b)?')), 'owner');
    assert.equal(undoableNeed(code('Owner question unanswered: (a) or (b)?')), 'owner');
  });
  it('B-467-T05: a plain code step with a committed browser check is not a check need', () => {
    assert.equal(undoableNeed(code('A committed browser check of the card, run in CI')), undefined);
    assert.equal(undoableNeed(code('Browser check committed with the step; CI runs it')), undefined);
  });
  // Review of #2419: the real acceptance lines of the two steps (2026-12-22, the longer ones of F-223-T04 cut).
  it('B-467-T05: F-242-T02 and F-223-T04, code steps with tests and a browser check, still freeze', () => {
    assert.equal(
      undoableNeed(
        code(
          'The live index lists active records by default and closed records (status closed, with closing date) through a filter, served by the backend through a validated interface and shown in the Workshop UI; the weekly closure recap is a query over closed records grouped Monday to Sunday, not a committed file; tests across the index and the API (closed hidden by default, shown with the filter, recap grouping), plus a browser check of the filter',
        ),
      ),
      undefined,
    );
    assert.equal(
      undoableNeed(
        code(
          "A coding.start_job Blue card offers Approve this job or Approve a lane (the queue's next steps on this repo, runner and model prefilled, a dollar cap and/or job count to set); the Workshop queue head offers the same; both built from Bricks parts (a new part starts in Bricks)",
          'Browser check of the card and the queue head against the design note, screenshot in the PR',
          '2026-12-14 (F-223-T09, owner "a for now, Telegram"): the dashboard\'s lane.approve card shows the lane with Reject only, and says it turns on by a tap in Telegram (today it still shows Approve, which the gate refuses with that reason); a test for it',
        ),
      ),
      undefined,
    );
  });
  it('B-467-T05: a committed test never covers a phone, printer, live or mock check', () => {
    for (const line of [
      'Failing test committed first; then checked on the phone',
      'Tested on a real printer; the log is committed',
      'Browser check of the live page, not committed',
      'Browser test committed, run in CI; compared with the approved mock',
      'Failing test committed first; the live service answers',
    ])
      assert.equal(undoableNeed(code(line, 'Unit tests')), 'check', line);
  });
  it('B-467-T05: a browser check no test in CI can make keeps the step out, whatever tests it asks for', () => {
    for (const words of [
      'on Safari',
      'on Android',
      'on a tablet',
      'with the owner',
      'with VoiceOver',
      'in production',
      'on NERV-02 after the update',
      'against the approved design',
    ])
      assert.equal(undoableNeed(code(`Browser check of the card ${words}`, 'Unit tests')), 'check', words);
  });
  it('B-467-T05: a browser check in a step that also needs an iPhone or a simulator stays out (B-182-T04)', () => {
    assert.equal(
      undoableNeed(
        code(
          'A browser check at 320-430 px: every visible control of the form ends inside its card; a test for it',
          "The When field matches the What field's height on iOS (iOS simulator, 390 px)",
        ),
      ),
      'check',
    );
  });
  it('B-467-T05: an owner question with no answer yet stays open, however it says so', () => {
    for (const words of [
      'not yet answered',
      'never answered',
      "hasn't been answered",
      'still to be answered',
      '(a) answered 2030-01-02, (b) not answered',
    ])
      assert.equal(undoableNeed(code(`Owner question, ${words}: (a) or (b)?`)), 'owner', words);
  });
  it('a browser check is a check need', () => {
    assert.equal(undoableNeed(code('Browser check of the card, screenshot in the PR')), 'check');
  });
  it('a live check is a check need', () => {
    assert.equal(undoableNeed({ title: 'Live check: the service answers', category: 'research' }), 'check');
  });
  it('a device or printer check is a check need', () => {
    assert.equal(undoableNeed(code('Checked on the phone at 390 px')), 'check');
    assert.equal(undoableNeed(code('The label is tested on the printer')), 'check');
    assert.equal(
      undoableNeed(code('On the phone the page scrolls in one column; a printer card on the dashboard')),
      undefined,
    );
    assert.equal(undoableNeed({ category: 'hardware', acceptance: ['Invented'] }), 'check');
  });
  it('a visual check against the approved mock is a check need', () => {
    assert.equal(undoableNeed(code('A screenshot beside the approved mock is attached')), 'check');
  });
  it('a screenshot as the evidence of a step that is not code is a check need; on a code step it is not', () => {
    assert.equal(undoableNeed({ category: 'research', acceptance: ['Evidence is the screenshot'] }), 'check');
    assert.equal(undoableNeed(code('Unit tests; a screenshot of the panel in the PR')), undefined);
  });
  it('a package request or a new package is a package need', () => {
    assert.equal(undoableNeed(code('Needs a NERV-PACKAGE-REQUEST for the parser')), 'package');
    assert.equal(undoableNeed(code('Adds a new npm package for diffs')), 'package');
  });
  it('Bricks first with no Bricks step named is a package need; with one named, dependsOn waits for it', () => {
    assert.equal(undoableNeed(code('Bricks first for the buttons; browser test en and it with axe')), 'package');
    assert.equal(undoableNeed(code('Bricks first: bricks:F-033-T40; browser test with axe')), undefined);
  });
  it('an ordinary code step with unit and browser tests is not', () => {
    assert.equal(
      undoableNeed(code('A failing test first, then the fix', 'Browser test in en and it with axe, run in CI')),
      undefined,
    );
  });

  describe('the 2026-12-18/19 cases', () => {
    it("B-199-T02: the approval of the card is the owner's", () => {
      assert.equal(
        undoableNeed({
          category: 'docs',
          acceptance: [
            "The agent runs `nerv job start` and records the Blue card it opens; it never approves that card itself (the approval is the owner's, B-199-T03)",
            'The agent runs this check itself (browser automation with screenshots, the CLI, logs or CI on this Mac)',
          ],
        }),
        'owner',
      );
    });
    it('B-111-T02: the live service answers', () => {
      assert.equal(
        undoableNeed({
          title: 'Live check: the service records health samples',
          category: 'research',
          acceptance: ['The live service answers /api/health/metrics with a sample less than a minute old'],
        }),
        'check',
      );
    });
    it('B-270-T02: the next update leaves the service running', () => {
      assert.equal(
        undoableNeed({
          title: 'Live check: the next nerv update leaves the service running',
          category: 'research',
          acceptance: ['Read only; waits for an agent allowed to read the live service'],
        }),
        'check',
      );
    });
    it('B-356-T01: the panel beside the approved mock', () => {
      assert.equal(
        undoableNeed(
          code(
            'Browser test committed failing first: the train head is a button that opens the train panel',
            'Kept implemented: visual: the train panel beside the approved mock is still to attach',
          ),
        ),
        'check',
      );
    });
    it('F-174-T12: Bricks first for the buttons', () => {
      assert.equal(
        undoableNeed(
          code('One button per installed agent CLI. Bricks first for the buttons; browser test en and it with axe'),
        ),
        'package',
      );
    });
    it('B-459-T01: ten CI runs of the browser tests', () => {
      assert.equal(
        undoableNeed(code('The overlapping element is named; ten CI runs of browser-extended without the failure')),
        'check',
      );
    });
  });

  it('undoableSteps names only the steps whose task file says so; a step with no file read is not left out', () => {
    const tasks = new Map<string, TaskText>([
      ['a:B-001-T01', code('🧑 Owner question first')],
      ['a:B-001-T02', code('Unit tests')],
    ]);
    assert.deepEqual(
      [...undoableSteps(['a:B-001-T01', 'a:B-001-T02', 'a:B-001-T03'], tasks)],
      [['a:B-001-T01', 'owner']],
    );
  });

  it('B-467-T05: a failing git cat-file leaves every step absent, so the freeze is as before', async () => {
    const texts = await readTaskTexts(
      [{ id: 'a', localPath: '/invented/a', defaultBranch: 'main' }],
      ['a:B-001-T01', 'a:B-001-T02'],
      async () => '',
    );
    assert.equal(texts.size, 0);
  });

  it('B-467-T05: a git that ends before it reads a long list of steps does not end the process', async () => {
    const steps = Array.from({ length: 5_000 }, (_, i) => `a:B-${100 + (i % 900)}-T${10 + (i % 90)}`);
    const texts = await readTaskTexts([{ id: 'a', localPath: '/invented/none', defaultBranch: 'main' }], steps);
    assert.equal(texts.size, 0);
  });

  it('readTaskTexts reads each repository in one cat-file on its origin default branch', async () => {
    const asked: string[] = [];
    const one = JSON.stringify({ title: 'é one' });
    const texts = await readTaskTexts(
      [{ id: 'a', localPath: '/invented/a', defaultBranch: 'main' }],
      ['a:B-001-T01', 'a:B-001-T02', 'b:B-001-T01', 'a:not-a-step'],
      async (cwd, input) => {
        asked.push(cwd, input);
        return `0123 blob ${Buffer.byteLength(one)}\n${one}\n` + 'origin/main:docs/work/tasks/B-001-T02.json missing\n';
      },
    );
    assert.deepEqual(asked, [
      '/invented/a',
      'origin/main:docs/work/tasks/B-001-T01.json\norigin/main:docs/work/tasks/B-001-T02.json\n',
    ]);
    assert.deepEqual([...texts], [['a:B-001-T01', { title: 'é one' }]]);
  });
});

// B-467-T07: four of the five jobs that ended with no changes on 2026-12-28 skipped for a wait their task file held only
// in words. The fixtures are shortened from those task files as they were that morning (nerv F-277-T02, F-087-T27,
// F-131-T02, F-143-T04), and as the same day's records change left them.
describe('B-467-T07 a step that waits only in its own words', () => {
  const task = (t: object): TaskText => ({ title: 'Invented step', category: 'code', ...t }) as TaskText;
  const open = (ids: string[]) => (id: string) => ids.includes(id);

  const F277_T02 = task({
    acceptance: [
      'Owner 2026-12-27 in chat: "For NERV: ideas plan for later". Not before the River, the Coding page and the old dashboard\'s move',
      'Failing tests first: a chain, a circle, a forgotten premise',
    ],
    dependsOn: [],
  });
  const F087_T27 = task({
    acceptance: [
      "Failing tests first with a stand-in model: advice shown, invented number dropped, no answer; then the Mosaico case itself, as modelled and turned over, with the printer pilot's real model",
    ],
    dependsOn: ['B-621-T01'],
  });
  const F131_T02 = task({
    acceptance: [
      "From the F-131 design review (2026-12-15): MCP Apps pages open only through F-234's sandboxed host; a second tap waits while a run is in flight",
    ],
    dependsOn: ['F-131-T01', 'F-130-T16'],
  });

  it('F-277-T02: "Not before …" with no day and no dependency for it is held, with its reason', () => {
    assert.equal(undoableNeed(F277_T02), 'later');
    assert.match(UNDOABLE_WORDS.later, /not to start yet/);
  });
  it('F-277-T02 after the records change: the wait is a dependency, so nothing holds it', () => {
    assert.equal(
      undoableNeed(
        task({
          acceptance: [
            ...(F277_T02.acceptance as string[]),
            '2026-12-28: "later" was only in words. It now waits on F-277-T03, the owner\'s word to start',
          ],
          dependsOn: ['F-277-T03'],
        }),
      ),
      undefined,
    );
  });
  it('a "not before" with a notBefore day holds nothing', () => {
    assert.equal(undoableNeed(task({ ...F277_T02, notBefore: '2030-02-01' })), undefined);
  });
  it('a line that says the wait is over holds nothing', () => {
    assert.equal(
      undoableNeed(task({ acceptance: ['Not before the River; that wait is over, the River closed on 2030-01-02'] })),
      undefined,
    );
  });

  it('F-087-T27: a run with the real model is held', () => {
    assert.equal(undoableNeed(F087_T27), 'model');
    assert.match(UNDOABLE_WORDS.model, /real model/);
  });
  it('F-087-T27 after the records change: the run moved to another step, so nothing holds it', () => {
    assert.equal(
      undoableNeed(
        task({
          acceptance: [
            "Failing tests first with a stand-in model: advice shown, invented number dropped; the Mosaico case's measurements are two of the fixtures",
            "2026-12-28: the run with the printer pilot's real model moved to F-087-T29, since a queue job cannot make one",
          ],
          dependsOn: ['B-621-T01'],
        }),
      ),
      undefined,
    );
  });

  it('F-131-T02: "only through F-234" while F-234 is open and not in dependsOn is held', () => {
    assert.equal(undoableNeed(F131_T02, open(['F-234-T02'])), 'through');
    assert.equal(undoableNeed(F131_T02, open(['F-234'])), 'through');
    assert.match(UNDOABLE_WORDS.through, /only through another/);
  });
  it('F-131-T02: with that record closed, or with the step in dependsOn, nothing holds it', () => {
    assert.equal(undoableNeed(F131_T02, open([])), undefined);
    assert.equal(undoableNeed(F131_T02), undefined);
    assert.equal(
      undoableNeed({ ...F131_T02, dependsOn: ['F-131-T01', 'F-234-T02'] } as TaskText, open(['F-234-T02', 'F-234'])),
      undefined,
    );
  });
  it('"only after" a step that is open and not in dependsOn is held; a plain mention holds nothing', () => {
    assert.equal(
      undoableNeed(task({ acceptance: ['Opens only after F-300-T04 is merged'], dependsOn: [] }), open(['F-300-T04'])),
      'through',
    );
    assert.equal(
      undoableNeed(
        task({ acceptance: ['Builds on F-300-T04 and F-234 as they are'], dependsOn: [] }),
        open(['F-300-T04', 'F-234']),
      ),
      undefined,
    );
  });
  it('a line that says the part moved to another step holds nothing', () => {
    assert.equal(
      undoableNeed(task({ acceptance: ['Pages open only through F-234; moved to F-131-T09'] }), open(['F-234'])),
      undefined,
    );
  });

  it('undoableSteps passes the open check on, so the freeze note can name the reason', () => {
    const tasks = new Map<string, TaskText>([['a:F-131-T02', F131_T02]]);
    assert.deepEqual([...undoableSteps(['a:F-131-T02'], tasks, open(['F-234-T02']))], [['a:F-131-T02', 'through']]);
    assert.deepEqual([...undoableSteps(['a:F-131-T02'], tasks)], []);
  });
});

const at = new Date('2030-01-07T09:00:00Z');
function node(id: string, placement: number): WorkGraphNode {
  const [repo, stepId] = id.split(':') as [string, string];
  return {
    id,
    repo,
    stepId,
    parent: `${repo}:${stepId.slice(0, 5)}`,
    kind: 'step',
    title: id,
    lane: 'agent',
    runner: null,
    areas: [],
    area: 'misc',
    areaRank: null,
    pinned: false,
    block: null,
    placement,
    ownerKind: null,
    remainingHours: 0.5,
    agentHours: 0.5,
    ownerHours: null,
    estimate: 0.5,
    estimateMissing: false,
    actualHours: null,
    status: 'planned',
    state: 'available',
    source: { repo, file: null, commit: null, url: null },
    slack: null,
    earliestStart: null,
    earliestStartAtLeast: false,
    implementedOn: null,
    closedOn: null,
    notBefore: null,
    prs: [],
    category: 'code',
    agentReady: true,
    claim: null,
    onCriticalPath: false,
    dependsOn: [],
    unlocks: [],
    mustFollow: [],
    mustPrecede: [],
  };
}

describe('B-467-T01 the freeze leaves such a step out', () => {
  const T1 = 'a:F-001-T01';
  const T2 = 'a:F-001-T02';
  const graph = () => [node(T1, 1), node(T2, 2)];

  it('is neither frozen nor carried, and the note names why in plain words; the ordinary step freezes', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const r = q.next(1, graph(), at, new Map(), [], new Map(), new Map(), new Map([[T1, 'check']]));
    assert.deepEqual(
      r.batch!.steps.map((s) => s.step),
      [T2],
    );
    assert.match(r.note, /a:F-001-T01 left out: needs a browser, visual, live, device or printer check/);
  });

  it('the owner naming it on the run overrides the rule', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const r = q.next(1, graph(), at, new Map(), [T1], new Map(), new Map(), new Map([[T1, 'owner']]));
    assert.deepEqual(r.batch!.steps[0]!.step, T1);
  });

  it('with nothing else to run, the queue is stuck with the reason, kept while it holds', () => {
    const q = new QueueStore(new DatabaseSync(':memory:'));
    const r = q.next(1, [node(T1, 1)], at, new Map(), [], new Map(), new Map(), new Map([[T1, 'package']]));
    assert.equal(r.frozen, false);
    assert.match(r.note, /a:F-001-T01 left out: needs a new package or a Bricks part first/);
    assert.deepEqual(q.stuckNow(1, [node(T1, 1)], at), [{ kind: 'undoable', step: T1, need: 'package' }]);
  });
});
