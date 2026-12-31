// F-192-T06: NERV runs the lander itself. A round over a fake GitHub (its REST answers), the real Lander with a stub
// tool: what may land lands, what may not says why, a failure goes to one repair and then to the owner, a run without
// an end is stuck, and a landing is proved by its commit. Invented data; nothing is merged.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { describe, it, mock } from 'node:test';
import type { LanderDeps } from '../src/lander.ts';
import { outsideBacklog } from '../src/landing-prs.ts';
import { landingFindings, landingText, ROUND_LIMIT_MS } from '../src/landing-rounds.ts';
import { inItalian } from '../src/notice-italian.ts';
import { partitionPrs } from '../src/queue-land.ts';
import { REVIEW_LIMIT_MS, REVIEW_TRIES } from '../src/pr-reviews.ts';
import { APPROVE, closing, pull, sha, world, type Pull } from './fixtures/landing-world.ts';

describe('F-192-T06 what lands by itself', () => {
  it('a derived closing lands with no review, and its commit on main is the proof', async () => {
    const w = world([
      closing(1),
      closing(2, { branch: 'sweep/0a1b2c3d', files: [{ filename: 'docs/archive/2026.md' }] }),
    ]);
    await w.round([1, 2]);
    assert.deepEqual(w.landed(), [
      [1, 'merged', 'closing'],
      [2, 'merged', 'closing'],
    ]);
    // The lander said so; main does not hold the commit: this is no landing.
    await w.round();
    assert.deepEqual(w.rounds.view()[0]!.unproved, [2, 1]);
    assert.match(
      landingFindings(w.rounds.view()[0])
        .map((f) => f.what)
        .join(),
      /#1 was said to have landed/,
    );
    w.now.main.add(sha(901)).add(sha(902));
    await w.round();
    const view = w.rounds.view()[0]!;
    assert.deepEqual(view.unproved, []);
    assert.deepEqual(
      view.landed.map((l) => [l.pr, l.commit, l.proved]),
      [
        [2, sha(902), true],
        [1, sha(901), true],
      ],
    );
    assert.deepEqual(landingFindings(view), []);
  });

  it('a commit GitHub cannot compare is named by its pull request, and the others are still proved', async () => {
    const w = world([closing(1), closing(2)]);
    await w.round([1, 2]);
    w.now.main.add(sha(901)).add(sha(902));
    w.now.refuse = (call) => call.includes(`compare/${sha(901)}`);
    await w.round();
    const view = w.rounds.view()[0]!;
    assert.deepEqual(
      view.landed.map((l) => [l.pr, l.proved]),
      [
        [2, true],
        [1, false],
      ],
    );
    assert.deepEqual([view.state, view.why], ['unread', 'The main branch could not be asked about #1.']);
    assert.equal(inItalian(view.why!), 'Al ramo principale non si è potuto chiedere di #1.');
    w.now.refuse = () => false;
    await w.round();
    assert.deepEqual([w.rounds.view()[0]!.state, w.rounds.view()[0]!.landed[1]!.proved], ['done', true]);
  });

  it('a closing that touches anything else, or whose review asks for changes, does not', async () => {
    const w = world([
      closing(1, { files: [{ filename: 'docs/work/a.json' }, { filename: 'src/a.ts' }] }),
      closing(2, { files: [{ filename: 'docs/work/a.ts', previous_filename: 'src/a.ts' }] }),
      closing(3, { by: 'somebody' }),
      closing(4, { from: 'somebody/alpha' }),
    ]);
    await w.round();
    assert.deepEqual(w.landed(), []);
    assert.deepEqual(w.words(), {
      1: 'it changes src/a.ts, which is not the backlog',
      2: 'it changes src/a.ts, which is not the backlog',
      3: 'not ours: somebody opened it',
      4: 'not ours: it comes from another copy of the project',
    });
    assert.equal(outsideBacklog([{ filename: 'docs/work/../../src/a.ts' }]), 'docs/work/../../src/a.ts');
    assert.equal(outsideBacklog([{ filename: 'docs/works/a' }]), 'docs/works/a');
    assert.equal(outsideBacklog([{ filename: 'docs/work/../agents/a.md' }]), 'docs/work/../agents/a.md');
  });

  it('a closing that changes the hours of many steps is not one; steps it closes have none left', async () => {
    const ids = Array.from({ length: 6 }, (_, i) => `F-001-T0${i}`);
    const files = ids.map((id) => ({ filename: `docs/work/tasks/${id}.json` }));
    const all = (status: string, agentHours: number) =>
      Object.fromEntries(ids.map((id) => [id, { status, effort: { agentHours } }]));
    const steps = all('implemented', 4);
    const w = world([
      closing(1, { files, steps, stepsAt: { [sha(1)]: all('implemented', 1) } }),
      closing(2, { files, steps, stepsAt: { [sha(2)]: all('closed', 0) } }),
    ]);
    await w.round([2]);
    assert.deepEqual(w.landed(), [[2, 'merged', 'closing']]);
    assert.match(w.words()[1]!, /hours of 6 steps/);
  });

  it("a closing whose text says it waits for the owner's answer does not", async () => {
    const w = world([closing(1, { body: 'Waits for the owner: is the step done?' })]);
    await w.round([1]);
    assert.deepEqual(w.landed(), []);
    assert.match(w.words()[1]!, /^waits for the owner's answer/);
  });

  it('a closing that changed after it was asked for is refused just before it lands', async () => {
    const w = world([closing(1)]);
    const inner = w.deps.readVerdict!;
    w.deps.readVerdict = async (repo, n) => {
      w.pulls[0]!.files = [{ filename: 'AGENTS.md' }];
      return inner(repo, n);
    };
    await w.round();
    assert.deepEqual(w.landed(), [[1, 'not-ready', 'closing']]);
    assert.match(w.lander.rows()[0]!.reason!, /changes AGENTS\.md/);
  });

  it('each other pull request says in words why it waits; a green one that nobody read says that', async () => {
    const w = world([
      pull(1, { comments: [APPROVE(sha(1))] }),
      pull(2, { draft: true }),
      pull(3, { checks: [['build', 'completed', 'failure']] }),
      pull(4, { mergeable: false }),
      pull(5, { checks: [['build', 'in_progress', null]] }),
      pull(6, { by: 'dependabot[bot]' }),
      pull(7, { base: 'feature/x' }),
      pull(8, { branch: 'train/1-2' }),
      pull(9, { checks: [] }),
      pull(10, {
        checks: [
          ['lint', 'completed', 'success'],
          ['build', 'queued', null],
        ],
      }),
    ]);
    await w.round();
    assert.deepEqual(w.words(), {
      1: 'its newest commit has no review yet: NERV has it read once its checks are green',
      2: 'its newest commit has no review yet: NERV has it read once its checks are green',
      3: 'check failed: build; the project keeper has it repaired',
      4: 'it conflicts with main; the project keeper has it repaired',
      5: 'its checks still run',
      6: 'not ours: dependabot[bot] opened it',
      7: 'it goes to feature/x, not to main',
      8: 'it is a train that a lander is landing',
      9: 'no check has run on it yet',
      10: 'it waits for GitHub’s runners',
    });
    assert.deepEqual([w.landed(), w.rounds.view()[0]!.back.map((b) => b.pr)], [[], [3, 4]], 'only ours are repaired');
    const calls = w.asked.length;
    await w.round();
    const again = w.asked.slice(calls).join('\n');
    assert.doesNotMatch(again, /pulls\/[3467]\b/, 'what a check or a conflict holds is not read again at once');
    assert.match(again, /pulls\/5\b/, 'checks that run are');
  });

  it('across the review and the lander: only a recorded approval of the newest commit lands', async () => {
    const w = world([
      pull(1),
      pull(2, { head: sha(22) }),
      pull(3),
      pull(4, { comments: [{ ...APPROVE(sha(4)), author: { login: 'voidbrain' }, authorAssociation: 'OWNER' }] }),
      pull(5),
      pull(6),
      pull(7, { body: 'Waits for the owner: which colour' }),
      pull(8, { by: 'dependabot[bot]', files: [{ filename: 'package-lock.json' }] }),
      pull(9),
    ]);
    for (const n of [1, 7, 8, 9]) w.read(n, 'APPROVE');
    w.read(2, 'APPROVE', sha(2)); // an older commit
    w.read(3, 'CHANGES');
    for (let i = 0; i < REVIEW_TRIES; i++) w.read(5, 'broke');
    w.read(6, 'running', sha(6), new Date(Date.now() - 2 * REVIEW_LIMIT_MS));
    await w.round([1, 9]);
    assert.deepEqual(w.landed(), [
      [1, 'merged', 'auto'],
      [9, 'merged', 'auto'],
    ]);
    const said = w.words();
    for (const [n, why] of [
      [2, /approval is of another commit/],
      [3, /^changes requested$/],
      [4, /has no review yet/],
      [5, /review failed 3 times/],
      [6, /review is stuck since/],
      [7, /^waits for the owner's answer/],
      [8, /^not ours: dependabot/],
    ] as const)
      assert.match(said[n]!, why);
    assert.deepEqual(w.repairs, [], 'a missing review is no failure to repair');
  });

  it('new hours wait while their switch is off, asked for before it or not, and land when it is on again', async () => {
    const w = world([pull(1, { branch: 'estimate/new-hours-2030-03-04' }), pull(2)]);
    w.read(1, 'APPROVE');
    w.read(2, 'APPROVE');
    assert.equal(await w.deps.autoRefusal!('alpha', 1, sha(1), 'auto'), null);
    w.now.hours = false;
    // One that the lander had already been given.
    assert.match(String(await w.deps.autoRefusal!('alpha', 1, sha(1), 'auto')), /switched off/);
    await w.round([1, 2]);
    assert.deepEqual(w.landed(), [[2, 'merged', 'auto']]);
    assert.match(w.words()[1]!, /new hours are switched off/);
    w.now.hours = true;
    await w.round([1]);
    assert.deepEqual(
      w.landed().find((l) => l[0] === 1),
      [1, 'merged', 'auto'],
    );
  });

  // Owner, 2026-12-30, "yes": the harness lands by itself once a second model approved the newest commit.
  it('a pull request of the harness lands on its approval, a closing of its backlog too, and never without one', async () => {
    const all = [pull(1), closing(2), closing(3), pull(4)];
    const w = world(all.map((p) => ({ ...p, from: 'voidbrain/project-harness' })));
    for (const n of [1, 3]) w.read(n, 'APPROVE', sha(n), new Date(), ['project-harness', 'security']);
    w.read(4, 'APPROVE', sha(4), new Date(), ['project-harness', 'design']);
    await w.round([1, 3], 'project-harness');
    assert.deepEqual(w.landed(), [
      [1, 'merged', 'auto'],
      [3, 'merged', 'auto'],
    ]);
    assert.match(w.words()[2]!, /has no review yet/);
    assert.match(w.words()[4]!, /read as a design change and is more than that/);
  });

  // The owner, 2026-12-30: "ten unread drafts, who handles them?"
  it('the draft of a finished job says who has it next; it is never landed as a draft', async () => {
    const misfit = "**The step's record does not fit this result**\n\n- the step still says ready";
    const red: Partial<Pull> = { checks: [['build', 'completed', 'failure']] };
    const w = world([
      pull(1, { draft: true }),
      pull(2, { draft: true, ...red }),
      pull(3, { draft: true, mergeable: false }),
      pull(4, { draft: true, body: misfit }),
      pull(5, { draft: true }),
      pull(6, { draft: true, body: 'Waits for the owner: which colour' }),
      pull(7, { draft: true, checks: [['build', 'in_progress', null]] }),
      pull(8, { draft: true, branch: 'feat/x', ...red }),
    ]);
    w.read(5, 'APPROVE');
    await w.round();
    assert.deepEqual(w.words(), {
      1: 'its newest commit has no review yet: NERV has it read once its checks are green',
      2: 'it is a draft: a check is red: build',
      3: 'it is a draft: it conflicts with main',
      4: 'it is a draft: the record of its step does not fit',
      5: 'it is approved, and NERV makes it ready next',
      6: "waits for the owner's answer: its own text says so",
      7: 'it is a draft: its checks still run',
      8: 'it is a draft',
    });
    assert.deepEqual([w.landed(), w.rounds.view()[0]!.back], [[], []]);
    for (const why of Object.values(w.words())) assert.doesNotMatch(inItalian(why), /\b(it|is|its)\b/);
    w.pulls[6]!.checks = [['build', 'completed', 'success']];
    await w.round();
    assert.match(w.words()[7]!, /has no review yet/, 'checks that ran are read again');
  });

  it('a closing behind its base lands on the gate’s yes for that commit, and never without it', () => {
    const w = world([closing(1)]);
    const list = [{ ...w.row(w.pulls[0]!), number: 1, mergeStateStatus: 'BEHIND' }];
    const green = (closings: number[], verdict: 'APPROVE' | 'NONE', head: string | null) =>
      partitionPrs('alpha', list, null, new Map([[1, { verdict, head, why: 'no review' }]]), new Set(closings)).green
        .length;
    assert.deepEqual(
      [
        green([1], 'APPROVE', sha(1)),
        green([1], 'APPROVE', null),
        green([1], 'NONE', sha(1)),
        green([], 'APPROVE', sha(1)),
      ],
      [1, 0, 0, 0],
    );
  });

  it('one that may land and has not for an hour is a finding, since it was ready', () => {
    const { rounds } = world([]);
    const at = (minutes: number) => new Date(Date.UTC(2026, 11, 30, 1, minutes));
    const end = (lands: boolean, minutes: number) =>
      rounds.end('alpha', { prs: [{ pr: 1, lands, why: 'x' }] }, at(minutes));
    const said = (minutes: number) => landingFindings(rounds.view(at(minutes))[0], at(minutes));
    rounds.begin('alpha', at(0));
    end(false, 0);
    end(true, 10);
    end(true, 60);
    assert.deepEqual(said(65), []);
    assert.deepEqual(
      said(75).map((f) => [f.subject, f.since]),
      [['ready #1', at(10).toISOString()]],
    );
  });

  it('a review that could not be read leaves the round unread, and what the round said stands', async () => {
    const w = world([pull(1), pull(2, { draft: true, branch: 'feat/x' })]);
    w.now.refuse = (call) => call.startsWith('gate');
    await w.round();
    const view = w.rounds.view()[0]!;
    assert.deepEqual([view.state, view.why], ['unread', 'The reviews of #1 could not be read.']);
    assert.deepEqual(w.words(), { 1: 'its review could not be read', 2: 'it is a draft' });
    assert.equal(inItalian(view.why!), 'Le revisioni di #1 non si sono potute leggere.');
  });

  it('GitHub not answering is written as not read, and the words of the last round stay', async () => {
    const w = world([pull(2, { draft: true })]);
    await w.round();
    w.now.down = true;
    await w.round();
    const view = w.rounds.view()[0]!;
    assert.equal(view.state, 'unread');
    assert.match(view.why!, /no network/);
    assert.equal(view.prs.length, 1);
  });
});

describe('F-192-T05 a failure goes to the project keeper', () => {
  const red = (n: number) => pull(n, { checks: [['build', 'completed', 'failure']] });
  const back = (w: ReturnType<typeof world>) => w.rounds.view()[0]!.back.map((b) => [b.pr, b.why]);

  it('that of a coding job at once, with no card and no message; once it is green it is nobody’s', async () => {
    const w = world([red(1)]);
    for (let i = 0; i < 3; i++) await w.round();
    assert.match(w.words()[1]!, /check failed: build; the project keeper has it repaired/);
    assert.deepEqual([back(w), w.said], [[[1, 'check failed: build']], []]);
    w.pulls[0]!.head = sha(11);
    w.pulls[0]!.checks = [['build', 'completed', 'success']];
    await w.round();
    assert.deepEqual(back(w), []);
  });

  it('whoever opened it in a session of his own has a day first; what is not ours is left alone', async () => {
    const w = world([pull(1, { branch: 'feat/x', mergeable: false }), { ...red(3), by: 'dependabot[bot]' }]);
    await w.round();
    assert.deepEqual(w.words(), {
      1: 'it conflicts with main; whoever opened it has a day to repair it',
      3: 'not ours: dependabot[bot] opened it',
    });
    assert.deepEqual(back(w), []);
    w.db.exec("UPDATE landing_repairs SET asked='2026-12-01T00:00:00.000Z'");
    for (let i = 0; i < 2; i++) await w.round();
    assert.deepEqual([back(w), w.said], [[[1, 'it conflicts with main']], []]);
  });

  it('with the repairs switched off it is on the owner’s list, told in one notice', async () => {
    const w = world([pull(1, { mergeable: false }), red(2)]);
    w.now.repairs = false;
    for (let i = 0; i < 2; i++) await w.round();
    assert.equal(w.words()[1], 'it conflicts with main; it is on the owner’s list');
    const list = '\nalpha#1 · it conflicts with main\nalpha#2 · check failed: build';
    assert.deepEqual(w.said, [`2 pull requests do not land and are on your list:${list}`]);
    assert.equal(
      inItalian(w.said[0]!),
      '2 pull request non vengono integrate e sono nella tua lista:\nalpha#1 · è in conflitto con main\nalpha#2 · controllo fallito: build',
    );
  });

  it('those of one day are one notice: what comes after it is told with the next day’s, unless it was mended', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 8, 9) });
    try {
      const w = world([red(1)]);
      w.now.repairs = false;
      const at = async (hour: number) => {
        mock.timers.setTime(Date.UTC(2030, 0, 8, 9 + hour));
        await w.round();
      };
      await at(0);
      w.pulls.push(red(2), red(3), red(4));
      await at(1);
      await at(23);
      assert.deepEqual(w.said, ['alpha#1 does not land and is on your list: check failed: build.']);
      w.pulls[3]!.checks = [['build', 'completed', 'success']];
      await at(24);
      assert.deepEqual(w.said.slice(1), [
        '2 pull requests do not land and are on your list:\nalpha#2 · check failed: build\nalpha#3 · check failed: build',
      ]);
      await at(80);
      assert.equal(w.said.length, 2, 'each is told once');
    } finally {
      mock.timers.reset();
    }
  });

  it('that of a coding job is the keeper’s at once, another one after the day', () => {
    const { rounds } = world([]);
    const at = (h: number) => new Date(Date.UTC(2026, 11, 30, h));
    const to = (pr: number, job: boolean, h: number) => rounds.sendBack('alpha', pr, sha(pr), 'red', job, at(h)).to;
    assert.deepEqual(
      [to(1, true, 0), to(2, false, 0), to(2, false, 23), to(2, false, 25)],
      ['keeper', 'maker', 'maker', 'keeper'],
    );
  });

  it('a check known to be unsteady runs once more first', async () => {
    const w = world([pull(1, { checks: [['windows', 'completed', 'failure']] })]);
    await w.round();
    assert.deepEqual(w.repairs, ['rerun #1']);
    assert.equal(w.words()[1], 'a check known to be unsteady runs once more');
    await w.round();
    assert.deepEqual(w.repairs, ['rerun #1', 'rerun #1']);
    assert.deepEqual(back(w), [[1, 'check failed: windows']]);
  });
});

describe('F-192-T06 a run that did not end is stuck, never done', () => {
  it('a round that began and has no end inside its limit', () => {
    const { rounds } = world([]);
    const start = new Date('2026-12-30T01:00:00.000Z');
    const after = (ms: number) => rounds.view(new Date(start.getTime() + ms))[0]!;
    rounds.begin('alpha', start);
    assert.equal(after(ROUND_LIMIT_MS - 1).state, 'running');
    assert.equal(after(ROUND_LIMIT_MS + 1).state, 'stuck');
    assert.match(landingFindings(after(ROUND_LIMIT_MS + 1))[0]!.what, /did not end/);
    assert.match(landingText([after(ROUND_LIMIT_MS + 1)]), /^alpha: stuck/);
    rounds.end('alpha', { prs: [] }, start);
    assert.equal(after(1).state, 'done');
    assert.equal(after(2 * 3_600_000).state, 'late');
  });

  it(
    'a lander left by an earlier NERV holds its project; past its limit only that very process is stopped',
    { skip: process.platform === 'win32' },
    async () => {
      const w = world([closing(1)], {
        lander: { retryMs: 50, readVerdict: undefined } as unknown as Partial<LanderDeps>,
      });
      const tool = w.deps.tool!;
      writeFileSync(tool, "console.log('ready'); setInterval(() => {}, 1000);");
      const old = spawn(process.execPath, [tool], { stdio: ['ignore', 'pipe', 'ignore'] });
      const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try {
        await new Promise((ready) => old.stdout.once('data', ready));
        const { execFileSync } = await import('node:child_process');
        const born = (pid: number) =>
          execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
            encoding: 'utf8',
            env: { ...process.env, LC_ALL: 'C' },
          }).trim();
        const run = (pid: number, limitMs: number) =>
          w.rounds.runBegan('alpha', { pid, born: born(pid), prs: [9], limitMs });
        run(old.pid!, 60_000);
        writeFileSync(tool, 'process.exit(0);');
        w.lander.request({ repo: 'alpha', pr: 1, head: sha(1) }, 'one', 'closing');
        await w.lander.settled('alpha');
        assert.equal(w.lander.rows()[0]!.state, 'waiting', 'one lander for each project');
        assert.equal(old.signalCode, null, 'inside its limit it goes on');
        w.now.merges.add(1);
        const ended = new Promise((done) => old.once('exit', (_code, signal) => done(signal)));
        run(old.pid!, 0);
        assert.equal(await ended, 'SIGTERM');
        for (let i = 0; i < 200 && w.lander.rows()[0]!.state !== 'merged'; i++)
          await new Promise((r) => setTimeout(r, 25));
        assert.equal(w.lander.rows()[0]!.state, 'merged', 'the next one starts');
        run(other.pid!, 0);
        w.lander.resume();
        assert.deepEqual(w.rounds.openRuns(), [], 'a number that now is another program: the run had ended');
        assert.equal(other.signalCode, null);
      } finally {
        w.lander.stop();
        old.kill('SIGKILL');
        other.kill('SIGKILL');
      }
    },
  );
});
