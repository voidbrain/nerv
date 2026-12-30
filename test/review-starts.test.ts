// F-192-T04: what may start a reader, asked before each one, and the day's tokens, which bind: a run holds its share from
// its start, and one that was killed or cut counts as that whole share. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW_DAY_TOKENS, REVIEW_RUN_TOKENS, reviewStand } from '../src/pr-reviews.ts';
import type { ReviewJobsDeps } from '../src/review-jobs.ts';
import { readInParts } from '../src/review-parts.ts';
import { NoVerdict } from '../src/review-run.ts';
import { budgetNotice, reviewLine } from '../src/review-words.ts';
import { job, sha, T0, world } from './fixtures/review-world.ts';

const jobs = (n: number) => Array.from({ length: n }, (_, i) => job(i + 1));
const DAY = 24 * 60 * 60_000;
const day = new Date(T0 - DAY);

describe('asked again before each start', () => {
  it('switched off while two run: no other starts, also when they end, and each says why it waits', async () => {
    let why: string | null = null;
    const w = world(jobs(8), { barred: () => why });
    await w.jobs.tick();
    why = 'reviews are switched off (config autoReview)';
    await w.jobs.idle();
    assert.equal(w.tasks.length, 2);
    assert.equal(w.row(3)!.note, why);
    why = null;
    await w.look();
    assert.equal(w.tasks.length, 8);
  });

  it('between two starts of one look too', async () => {
    let asked = 0;
    const w = world(jobs(4), { barred: async () => (++asked > 2 ? "GitHub's hourly limit is nearly used up" : null) });
    await w.look();
    assert.equal(w.tasks.length, 1, 'once for the look, once for the first start');
  });

  it('a question that cannot be answered starts none', async () => {
    let asked = 0;
    const w = world(jobs(2), {
      barred: () => {
        if (++asked > 1) throw new Error('invented');
        return null;
      },
    });
    await w.look();
    assert.deepEqual(w.tasks, []);
  });
});

describe('switched off while a reader is at work', () => {
  const OFF = 'reviews are switched off (config autoReview)';
  const slow = (stopped: () => void, end: (yes: () => void) => void, ignores = false) =>
    ((_p, _t, { signal }) =>
      new Promise((done, fail) => {
        const yes = () => done({ verdict: 'APPROVE', findings: [], tokens: 700, usage: [] });
        signal.addEventListener('abort', () => {
          stopped();
          if (!ignores) fail(new NoVerdict('NERV stopped it', null));
        });
        end(yes);
      })) as ReviewJobsDeps['read'];

  it(
    'it is stopped at once, says nothing anywhere, its tokens count, and it has not lost a try',
    { timeout: 10_000 },
    async () => {
      let off: string | null = null;
      let stopped = 0;
      const w = world(jobs(1), {
        off: () => off,
        offEveryMs: 5,
        runTokens: 1400,
        read: slow(
          () => stopped++,
          () => {},
        ),
      });
      await w.jobs.tick();
      assert.equal(w.row(1)!.state, 'running');
      off = OFF;
      await w.jobs.idle(); // no other look
      assert.deepEqual([stopped, w.row(1)!.state, w.row(1)!.tries, w.row(1)!.note], [1, 'waiting', 0, OFF]);
      assert.equal(w.reviews.tokensSince(day), 1400);
      await w.look();
      assert.deepEqual([w.comments, w.notices, w.tasks.length], [[], [], 0]);
      assert.equal(w.reviews.lastLook()!.why, OFF);
    },
  );

  it('a reader that answers all the same is not heard', { timeout: 10_000 }, async () => {
    let off: string | null = null;
    let yes = () => {};
    const w = world(jobs(1), {
      off: () => off,
      offEveryMs: 60_000,
      read: slow(
        () => {},
        (f) => (yes = f),
        true,
      ),
    });
    await w.jobs.tick();
    off = OFF;
    yes();
    await w.jobs.idle();
    assert.deepEqual([w.row(1)!.state, w.row(1)!.tries, w.comments], ['waiting', 0, []]);
    assert.equal(w.reviews.tokensSince(day), 700);
    off = null;
    w.prs[0]!.head = 'c'.repeat(40);
    await w.jobs.tick();
    yes();
    await w.jobs.idle();
    assert.equal(w.row(1)!.state, 'approved', 'switched on again it goes on');
  });
});

it('the harness is read as a sensitive change, its records too, by a strong model that did not build it', async () => {
  const w = world(
    [
      {
        ...jobs(1)[0]!,
        files: ['docs/work/records/F-001.md'],
        commits: [{ oid: jobs(1)[0]!.head, message: 'A change\n\nCo-Authored-By: Claude Opus 5.5' }],
      },
    ],
    {
      repos: () => [{ id: 'project-harness', localPath: '/harness' }],
    },
  );
  await w.look();
  const [row] = w.reviews.of('project-harness', 1);
  assert.deepEqual([row!.class, row!.state, row!.model], ['security', 'approved', 'claude-opus-5-6']);
  assert.equal(w.prs[0]!.draft, false, 'an approved draft is ready');
});

describe("the day's tokens", () => {
  // F-192-T19 (changed on purpose, owner 2026-12-30: "dont stop for the 25m limit"): the day's amount is told, never a stop.
  const told = (w: ReturnType<typeof world>) =>
    w.notices.filter((n) => /^The reviews of the last 24 hours/.test(n)).length;

  it('more than the day was planned for stops no review, and is told once in 24 hours', async () => {
    const w = world(jobs(6), { dayTokens: 2500, runTokens: 1000 });
    await w.look();
    assert.deepEqual([w.tasks.length, told(w)], [6, 1]);
    for (let h = 1; h <= 23; h++) {
      w.state.now = T0 + h * 60 * 60_000;
      await w.look();
    }
    assert.equal(told(w), 1);
  });

  // F-192-T21: the notice comes while reviews run: what ended counts as used, what runs as what it used so far.
  const holding = (soFar: number) => {
    const release: (() => void)[] = [];
    const read = ((_p, _t, o) => {
      (o as { onUse?: (tokens: number) => void }).onUse?.(soFar);
      return new Promise((done) =>
        release.push(() => done({ verdict: 'APPROVE', findings: [], tokens: 100, usage: [] })),
      );
    }) as ReviewJobsDeps['read'];
    return { read, release: () => release.forEach((f) => f()) };
  };

  it('is told while reviews still run, as what they really used so far', async () => {
    const h = holding(1500);
    const w = world(jobs(2), { dayTokens: 2500, runTokens: 1000, read: h.read });
    await w.jobs.tick();
    w.state.now += 5 * 60_000;
    await w.jobs.tick();
    assert.equal(told(w), 1, 'two readers at work, 3000 used so far');
    h.release();
    await w.jobs.idle();
  });

  it('what runs counts as what it used so far, not as its whole share', async () => {
    const h = holding(100);
    const w = world(jobs(2), { dayTokens: 1500, runTokens: 1000, read: h.read });
    await w.jobs.tick();
    w.state.now += 5 * 60_000;
    await w.jobs.tick();
    assert.equal(told(w), 0, '200 used so far, though 2000 are held');
    h.release();
    await w.jobs.idle();
  });

  it('less than that is not told', async () => {
    const w = world(jobs(2), { dayTokens: 2500, runTokens: 1000 });
    await w.look();
    assert.deepEqual([w.tasks.length, told(w)], [2, 0]);
  });

  it('a restart does not tell it again; the next day that passes it is told', async () => {
    const all = jobs(6);
    const w = world(all.slice(0, 3), { dayTokens: 1500, runTokens: 1000 });
    await w.look();
    assert.equal(told(w), 1);
    for (let i = 0; i < 3; i++) {
      w.state.now += 60 * 60_000;
      await w.look(w.start());
    }
    assert.equal(told(w), 1, 'three restarts');
    w.state.now = T0 + 25 * 60 * 60_000;
    w.prs.push(...all.slice(3));
    await w.look(w.start());
    await w.look(w.start());
    assert.equal(told(w), 2);
  });

  it('what runs counts as its whole share until it ends', async () => {
    let asked = 0;
    const w = world(jobs(8), {
      dayTokens: 3000,
      runTokens: 1400,
      read: async () => {
        asked++;
        await new Promise((r) => setTimeout(r, 20));
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
    });
    await w.jobs.tick();
    assert.equal(w.reviews.tokensSince(day), 2800, 'two run');
    await w.jobs.idle();
    assert.deepEqual([asked, w.reviews.tokensSince(day)], [8, 8000]);
  });

  it('a run that was killed counts as its whole share; one that never began a reader counts nothing', async () => {
    const killed = world(jobs(1), { dayTokens: 10_000, runTokens: 1400 });
    killed.state.answer = new NoVerdict('the reader was not done in 25 minutes', null);
    await killed.look();
    assert.equal(killed.reviews.tokensSince(day), 1400);
    const none = world(jobs(1), { dayTokens: 10_000, runTokens: 1400 });
    none.state.answer = new Error('its commits could not be fetched: invented');
    await none.look();
    assert.equal(none.reviews.tokensSince(day), 0);
  });

  it('a restart in the middle counts the run it cut, also of a pull request that has moved on', async () => {
    const w = world(jobs(1), {
      runTokens: 1400,
      read: (_p, _t, { signal }) =>
        new Promise((_, fail) => signal.addEventListener('abort', () => fail(new NoVerdict('NERV stopped it', null)))),
    });
    await w.jobs.tick();
    w.jobs.stop();
    await w.jobs.idle();
    w.reviews.gone(w.row(1)!.id);
    w.prs.length = 0;
    const next = w.start();
    await next.tick();
    assert.equal(w.reviews.tokensSince(day), 1400);
    assert.equal(w.reviews.tokensSince(new Date(T0 + DAY)), 0, 'it has ended: tomorrow starts at nothing');
    next.stop();
  });

  it('three tries count three times, and a new day starts anew', async () => {
    const w = world(jobs(1), { runTokens: 1400 });
    w.state.answer = new NoVerdict('the reader was not done in 25 minutes', null);
    for (let i = 0; i < 4; i++) {
      await w.look();
      w.state.now += 2 * 60 * 60_000;
    }
    assert.equal(w.reviews.tokensSince(day), 3 * 1400);
  });

  it('what no other try can mend is not tried again', async () => {
    const w = world(jobs(1));
    w.state.answer = new NoVerdict('no reader can open a.zip', 0, [], true);
    await w.look();
    assert.deepEqual([w.row(1)!.state, w.row(1)!.tries, w.notices.length], ['failed', 1, 1]);
  });

  it('a reader is told its share, and a day holds five whole ones', async () => {
    let share = 0;
    const w = world(jobs(1), {
      read: async (_p, _t, { tokens }) => {
        share = tokens;
        return { verdict: 'APPROVE', findings: [], tokens: 1, usage: [] };
      },
    });
    await w.look();
    assert.equal(share, REVIEW_RUN_TOKENS);
    assert.equal(REVIEW_DAY_TOKENS / REVIEW_RUN_TOKENS, 5);
  });
});

describe('a subscription whose use cannot be read (F-192-T21)', () => {
  const MIN = 60_000;
  const said = (w: ReturnType<typeof world>) => w.notices.filter((n) => /subscription/i.test(n)).length;
  const holdOne = () => {
    const release: (() => void)[] = [];
    const read = (() =>
      new Promise((done) =>
        release.push(() => done({ verdict: 'APPROVE', findings: [], tokens: 100, usage: [] })),
      )) as ReviewJobsDeps['read'];
    return { read, release: () => release.splice(0).forEach((f) => f()) };
  };

  it('starts none for 30 minutes, then one line, then one at a time and slower', async () => {
    const h = holdOne();
    const w = world(jobs(3), { read: h.read, unreadable: () => true } as Partial<ReviewJobsDeps>);
    await w.jobs.tick();
    w.state.now = T0 + 29 * MIN;
    await w.jobs.tick();
    assert.deepEqual([w.tasks.length, said(w)], [0, 0], 'it waits up to 30 minutes');
    w.state.now = T0 + 31 * MIN;
    await w.jobs.tick();
    assert.deepEqual([w.reviews.open().filter((r) => r.state === 'running').length, said(w)], [1, 1], 'one, and told');
    w.state.now = T0 + 32 * MIN;
    await w.jobs.tick();
    assert.equal(w.reviews.open().filter((r) => r.state === 'running').length, 1, 'one at a time');
    h.release();
    await w.jobs.idle();
    assert.equal(w.reviews.open().filter((r) => r.state === 'running').length, 0, 'the next one is not at once');
    w.state.now = T0 + 50 * MIN;
    await w.jobs.tick();
    assert.deepEqual(
      [w.reviews.open().filter((r) => r.state === 'running').length, said(w)],
      [1, 1],
      'later, not told again',
    );
    h.release();
    await w.jobs.idle();
  });

  it('read again, it starts as before', async () => {
    let unread = true;
    const w = world(jobs(3), { unreadable: () => unread } as Partial<ReviewJobsDeps>);
    await w.look();
    assert.equal(w.tasks.length, 0);
    unread = false;
    await w.look();
    assert.equal(w.tasks.length, 3);
  });
});

describe('F-192-T20: a large review is read in parts, a second reading only what changed', () => {
  const many = Array.from({ length: 130 }, (_, i) => `src/d${i % 13}/f${i}.ts`);

  it('a change read before is read from the head of that reading, with its findings', async () => {
    const w = world(jobs(1));
    w.state.answer = 'CHANGES';
    await w.look();
    w.prs[0]!.head = sha('b');
    w.state.answer = 'APPROVE';
    await w.look();
    assert.equal(w.tasks.length, 2);
    assert.equal(w.tasks[1]!.from, sha('a'));
    assert.equal(w.tasks[1]!.since?.head, sha('a'));
    assert.equal(w.tasks[1]!.since?.findings.length, 1);
  });

  it('the whole change is read again when its base moved under it', async () => {
    const w = world(jobs(1));
    await w.look();
    w.prs[0]!.head = sha('b');
    w.state.bases[sha('b')] = sha('1');
    await w.look();
    assert.equal(w.tasks[1]!.from, sha('1'));
    assert.equal(w.tasks[1]!.since, undefined);
  });

  it('a change too large for one reading is split by directory, each part read, then one look at the joins', async () => {
    const w = world([job(1, { files: many })]);
    await w.look();
    const parts = w.tasks.slice(0, -1);
    assert.ok(parts.length >= 2);
    assert.ok(parts.every((t) => t.only && t.only.length <= 50 && !t.joins));
    assert.deepEqual([...parts.flatMap((t) => t.only!)].sort(), [...many].sort());
    assert.equal(w.tasks.at(-1)!.joins, true);
    assert.equal(w.row(1)!.state, 'approved');
    assert.equal(w.row(1)!.tokens, 1000 * w.tasks.length);
  });

  it('a part that asks for changes ends the review with the findings of the parts, with no last look', async () => {
    let n = 0;
    const w = world([job(1, { files: many })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        const bad = ++n === 2;
        const findings = bad ? [{ where: 'src/a.ts:1', what: 'It is wrong.', blocking: true, security: false }] : [];
        return { verdict: bad ? 'CHANGES' : 'APPROVE', findings, tokens: 1000, usage: [] };
      },
    });
    await w.look();
    assert.equal(w.row(1)!.state, 'changes');
    assert.equal(w.row(1)!.findings.length, 1);
    assert.ok(w.tasks.every((t) => !t.joins));
  });

  it('a part that passes its share is split and goes on; what the others found is kept', async () => {
    let n = 0;
    const w = world([job(1, { files: many })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        n++;
        if (n === 2) throw new NoVerdict('it needs more than its share', 600, [], true, true);
        const findings =
          n === 1 ? [{ where: 'src/a.ts:1', what: 'It is wrong.', blocking: true, security: false }] : [];
        return { verdict: n === 1 ? 'CHANGES' : 'APPROVE', findings, tokens: 1000, usage: [] };
      },
    });
    await w.look();
    const over = w.tasks[1]!.only!;
    const halves = [w.tasks[2]!.only!, w.tasks[3]!.only!];
    assert.deepEqual([...halves.flat()].sort(), [...over].sort());
    assert.equal(w.row(1)!.state, 'changes');
    assert.equal(w.row(1)!.findings.length, 1);
    assert.equal(w.row(1)!.tries, 1);
  });

  it('what could not be read is named and is never taken as read', async () => {
    const w = world([job(1, { files: ['src/a.ts', 'src/b.ts'] })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        if (!task.only || task.only.length > 1 || task.only[0] === 'src/b.ts')
          throw new NoVerdict('it needs more than its share', 600, [], true, true);
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
    });
    await w.look();
    assert.equal(w.row(1)!.state, 'failed');
    assert.match(w.row(1)!.note ?? '', /not read: src\/b\.ts/);
  });

  it('what a review in parts used so far counts every part, not only the one it reads now', async () => {
    const used: number[] = [];
    await readInParts(
      async (_p, _t, o) => {
        o.onUse?.(400);
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
      5000,
      '/invented',
      { repo: 'alpha', pr: 1, title: '', class: 'design', head: sha('a'), from: sha('0'), model: 'x' },
      ['a/1', 'b/2'],
      [['a/1'], ['b/2']],
      { signal: new AbortController().signal, limitMs: 1000, onUse: (n) => used.push(n) },
    );
    assert.deepEqual(used, [400, 1400, 2400]);
  });

  const wrong = { where: 'src/a.ts:1', what: 'It is wrong.', blocking: true, security: false };
  const yes = { verdict: 'APPROVE' as const, findings: [], tokens: 1000, usage: [] };

  it('a finding that must be mended ends the review as a no, also when a later part breaks', async () => {
    let n = 0;
    const w = world([job(1, { files: many })], {
      read: async () => {
        if (++n === 1) return { ...yes, verdict: 'CHANGES', findings: [wrong] };
        if (n === 2) throw new NoVerdict('the reader gave no answer', 500);
        return yes;
      },
    });
    await w.look();
    await w.look();
    assert.equal(w.row(1)!.state, 'changes', 'no later try can turn it into a yes');
    assert.deepEqual(w.row(1)!.findings[0], wrong);
    assert.match(w.row(1)!.findings[1]!.what, /not read whole: the reader gave no answer/);
    assert.equal(w.reviews.again('alpha', 1, new Date(T0)), 0);
  });

  it('nor when a later part ends with an error of another kind: what came before is kept and counted', async () => {
    let n = 0;
    const w = world([job(1, { files: many })], {
      read: async () => {
        if (++n === 1) return { ...yes, verdict: 'CHANGES', findings: [wrong] };
        if (n === 2) throw new Error('its commits could not be fetched');
        return yes;
      },
    });
    await w.look();
    await w.look();
    assert.deepEqual([w.row(1)!.state, w.row(1)!.findings[0], w.row(1)!.tokens], ['changes', wrong, 1000]);
    assert.match(w.row(1)!.findings[1]!.what, /its commits could not be fetched/);
  });

  it('nor when NERV was switched off, or started again, in the middle: the next try of that commit still says no', async () => {
    for (const how of ['off', 'restart']) {
      let n = 0;
      let off: string | null = null;
      const w = world([job(1, { files: many })], {
        off: () => off,
        read: async () => {
          if (++n === 1) return { ...yes, verdict: 'CHANGES', findings: [wrong] };
          if (n > 2) return yes;
          if (how === 'restart') return new Promise(() => undefined); // cut with NERV itself
          off = 'reviews are switched off (config autoReview)';
          throw new NoVerdict('NERV stopped it', 0);
        },
      });
      if (how === 'off') {
        await w.look();
        off = null;
        await w.look();
      } else {
        await w.jobs.tick();
        while (n < 2) await new Promise((r) => setImmediate(r));
        await w.look(w.start());
      }
      assert.ok(n > 2, `${how}: it was read again`);
      assert.deepEqual([w.row(1)!.state, w.row(1)!.findings], ['changes', [wrong]], how);
    }
  });

  it('a no whose findings are all small is kept as a no too', async () => {
    let n = 0;
    const small = { ...wrong, blocking: false };
    const w = world([job(1, { files: many })], {
      read: async () => {
        if (++n === 1) return { ...yes, verdict: 'CHANGES', findings: [small] };
        if (n === 2) throw new Error('its commits could not be fetched');
        return yes;
      },
    });
    await w.look();
    await w.look();
    assert.equal(w.row(1)!.state, 'changes');
  });

  it('nor when a file could not be read', async () => {
    const w = world([job(1, { files: ['src/a.ts', 'src/b.ts'] })], {
      read: async (_p, task) => {
        if (task.only?.[0] === 'src/a.ts' && task.only.length === 1)
          return { ...yes, verdict: 'CHANGES', findings: [wrong] };
        throw new NoVerdict('it needs more than its share', 600, [], true, true);
      },
    });
    await w.look();
    assert.equal(w.row(1)!.state, 'changes');
    assert.match(w.row(1)!.findings[1]!.what, /src\/b\.ts/);
  });

  it('each reading has its own limit; one that does not end is stopped, and no other begins after it', async () => {
    let n = 0;
    const stopped: boolean[] = [];
    const reading = readInParts(
      (_p, _t, o) => {
        if (++n === 1) return Promise.resolve({ ...yes, verdict: 'CHANGES' as const, findings: [wrong] });
        o.signal.addEventListener('abort', () => stopped.push(true));
        return new Promise(() => undefined);
      },
      5000,
      '/invented',
      { repo: 'alpha', pr: 1, title: '', class: 'design', head: sha('a'), from: sha('0'), model: 'x' },
      ['a/1', 'b/2', 'c/3'],
      [['a/1'], ['b/2'], ['c/3']],
      { signal: new AbortController().signal, limitMs: 10, graceMs: 10 },
    );
    const v = await reading;
    assert.deepEqual([v.verdict, v.findings[0], v.tokens], ['CHANGES', wrong, 6000], 'what was found and used is kept');
    assert.deepEqual([n, stopped], [2, [true]]);
  });

  it('a review in parts is at work for as long as its parts go on, not stuck after the limit of one', async () => {
    const seen: string[] = [];
    const w = world([job(1, { files: many })], {
      read: async () => {
        w.state.now += 20 * 60_000;
        seen.push(reviewStand(w.row(1)!, new Date(w.state.now)));
        return yes;
      },
    });
    await w.look();
    assert.ok(seen.length >= 3);
    assert.deepEqual([...new Set(seen)], ['running']);
  });

  it('a change whose files GitHub does not list whole is given to one reader, never to parts of a short list', async () => {
    const w = world([job(1, { files: many, changed: 3200 })]);
    await w.look();
    assert.equal(w.tasks.length, 1);
    assert.equal(w.tasks[0]!.only, undefined);
  });

  it('a first reading of a lighter class does not count for a change that became a security one', async () => {
    const pr = job(1);
    const w = world([pr]);
    await w.look();
    pr.head = sha('b');
    pr.files = [...pr.files, 'src/gate.ts'];
    await w.look();
    assert.equal(w.tasks[1]!.class, 'security');
    assert.equal(w.tasks[1]!.since, undefined);
  });

  it('the page and the owner name a review that used more than 3 million tokens, with its change', async () => {
    const w = world(jobs(1));
    await w.look();
    const big = { ...w.row(1)!, tokens: 3_500_000 };
    assert.match(reviewLine(big, new Date(T0)), /3\.5 million tokens/);
    assert.doesNotMatch(reviewLine({ ...big, tokens: 2_900_000 }, new Date(T0)), /million tokens/);
    assert.match(budgetNotice(26e6, 25e6, 'en', [big]), /alpha#1/);
  });
});

describe('a look that did not happen leaves its reason', () => {
  it('the last whole look, the last try, why it was not whole and since when', async () => {
    let why: string | null = null;
    const w = world([], { barred: () => why });
    const at = (ms: number) => new Date(T0 + ms).toISOString();
    assert.equal(w.reviews.lastLook(), null);
    await w.look();
    assert.deepEqual(w.reviews.lastLook(), { at: at(0), tried: at(0), why: null, since: null });
    why = 'another base is the active one';
    for (const minute of [5, 10]) {
      w.state.now = T0 + minute * 60_000;
      await w.look();
    }
    assert.deepEqual(w.reviews.lastLook(), { at: at(0), tried: at(600_000), why, since: at(300_000) });
    why = null;
    w.state.down = true;
    w.state.now = T0 + 900_000;
    await w.look();
    assert.deepEqual(w.reviews.lastLook()!.why, 'these projects were not read: alpha');
    assert.equal(w.reviews.lastLook()!.at, at(0));
    w.state.down = false;
    await w.look();
    assert.deepEqual(w.reviews.lastLook(), { at: at(900_000), tried: at(900_000), why: null, since: null });
  });
});
