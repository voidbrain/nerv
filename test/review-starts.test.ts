// F-192-T04: what may start a reader, asked before each one, and the day's tokens, which bind: a run holds its share from
// its start, and one that was killed or cut counts as that whole share. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { REVIEW_DAY_TOKENS, REVIEW_RUN_TOKENS } from '../src/pr-reviews.ts';
import type { ReviewJobsDeps } from '../src/review-jobs.ts';
import { NoVerdict } from '../src/review-run.ts';
import { job, T0, world } from './fixtures/review-world.ts';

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
  it('an evening and the next morning are one day: the last 24 hours count, and it is told once', async () => {
    const w = world(jobs(6), { dayTokens: 2500, runTokens: 1000 });
    const evening = new Date(T0);
    evening.setHours(23, 0, 0, 0);
    w.state.now = evening.getTime();
    await w.look();
    assert.equal(w.tasks.length, 2);
    for (let h = 1; h <= 23; h++) {
      w.state.now = evening.getTime() + h * 60 * 60_000;
      await w.look();
    }
    assert.equal(w.tasks.length, 2, 'the next morning too');
    assert.match(w.row(6)!.note!, /tokens of the last 24 hours' reviews are used up/);
    assert.equal(w.notices.filter((n) => /^The reviews of the last 24 hours/.test(n)).length, 1);
    w.state.now = evening.getTime() + 25 * 60 * 60_000;
    await w.look();
    assert.equal(w.tasks.length, 4);
  });

  it('a restart does not tell it again; the next time it runs out it is told', async () => {
    const w = world(jobs(4), { dayTokens: 1500, runTokens: 1000 });
    const told = () => w.notices.filter((n) => /^The reviews of the last 24 hours/.test(n)).length;
    await w.look();
    await w.look();
    assert.equal(told(), 1);
    for (let i = 0; i < 3; i++) {
      w.state.now += 60 * 60_000;
      await w.look(w.start());
    }
    assert.equal(told(), 1, 'three restarts');
    w.state.now = T0 + 25 * 60 * 60_000;
    await w.look(w.start());
    await w.look(w.start());
    assert.equal(told(), 2);
  });

  it('no start could pass the limit: what runs holds its whole share', async () => {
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
    // 1000 used by each: after two, 2000 and a share of 1400 would pass 3000.
    assert.deepEqual([asked, w.reviews.tokensSince(day)], [2, 2000]);
    assert.match(w.row(3)!.note!, /tokens of the last 24 hours' reviews are used up/);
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
