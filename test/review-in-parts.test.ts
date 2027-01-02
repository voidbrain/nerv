// F-192-T20: a large change is read in parts, and what a part found is never lost. Neutral invented data.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reviewStand } from '../src/pr-reviews.ts';
import { readInParts } from '../src/review-parts.ts';
import { filesBetween } from '../src/review-reads.ts';
import { NoVerdict, type ReviewTask } from '../src/review-run.ts';
import { budgetNotice, reviewLine } from '../src/review-words.ts';
import { job, sha, T0, world } from './fixtures/review-world.ts';

const jobs = (n: number) => Array.from({ length: n }, (_, i) => job(i + 1));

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

  it('the last look at the joins may use what any reading may: three large reviews failed with a fifth of it', async () => {
    const w = world([job(1, { files: many })], {
      runTokens: 5000,
      read: async (_p, task, o) => {
        w.tasks.push(task);
        // As measured on 2026-12-31: every part was read, and the joins alone took more than a fifth.
        const used = task.joins ? 1500 : 1000;
        if (used > o.tokens!) throw new NoVerdict('it needs more than its share', used, [], true, true);
        return { verdict: 'APPROVE', findings: [], tokens: used, usage: [] };
      },
    });
    await w.look();
    assert.equal(w.row(1)!.note, null);
    assert.equal(w.row(1)!.state, 'approved');
  });

  it('a review ends at its limit in all, over its parts and its tries; one the owner asks for again has a new one', async () => {
    const w = world([job(1, { files: many })], {
      runTokens: 5000,
      totalTokens: 7000,
      read: async (_p, task, o) => {
        w.tasks.push(task);
        if (o.tokens < 3000) throw new NoVerdict('it needs more than its share', o.tokens, [], true, true);
        return { verdict: 'APPROVE', findings: [], tokens: 3000, usage: [] };
      },
    });
    await w.look();
    // Two parts of 3000, and the third has only the 1000 that are left: nothing is read after it.
    assert.equal(w.tasks.length, 3);
    assert.equal(w.row(1)!.state, 'failed');
    assert.equal(w.row(1)!.tokens, 7000);
    assert.equal(w.row(1)!.note, 'it needs more than the 0.0 million tokens of one review in all');
    await w.look();
    assert.equal(w.tasks.length, 3, 'it is not tried again by itself');
    w.state.now += 10 * 60_000; // the pause after a review that failed
    w.reviews.again('alpha', 1, new Date(w.state.now));
    await w.look();
    assert.equal(w.tasks.length, 6);
  });

  it('a review over 3 million tokens is told once, and goes on', async () => {
    const w = world([job(1, { files: many })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        return { verdict: 'APPROVE', findings: [], tokens: 1_200_000, usage: [] };
      },
    });
    await w.look();
    await w.look();
    assert.equal(w.row(1)!.state, 'approved');
    const told = w.notices.filter((n) => n.includes('alpha#1'));
    assert.deepEqual(told, [
      'The review of alpha#1 used 4.8 million tokens, more than the 3 million one should need. This did not stop it.',
    ]);
  });

  it('a review over 3 million tokens is told also when a restart of NERV cut it; one that failed says it once', async () => {
    const told = (w: ReturnType<typeof world>) => w.notices.filter((n) => n.includes('alpha#1'));
    const w = world(jobs(1));
    await w.look();
    w.db.exec("UPDATE pr_reviews SET state='waiting', tokens=5000000");
    w.state.now += 60 * 60_000;
    await w.look();
    assert.equal(w.row(1)!.state, 'approved');
    assert.match(told(w).join(), /^The review of alpha#1 used 5\.0 million tokens, .*did not stop it\.$/);
    const f = world(jobs(1), {
      read: async () => {
        throw new NoVerdict('it gave up', 4_000_000, [], true);
      },
    });
    await f.look();
    assert.equal(f.row(1)!.state, 'failed');
    assert.equal(told(f).length, 1);
    assert.match(told(f)[0]!, /failed/);
  });

  it('a part that asks for changes ends the review with the findings of the parts, the last look at the joins included', async () => {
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
    // Changed on purpose: without this look nobody would read the joins, since the next commit is only the difference.
    assert.equal(w.tasks.filter((t) => t.joins).length, 1);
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
    assert.match(w.row(1)!.findings[1]!.what, /not read whole/);
    assert.equal(w.row(1)!.note, 'the reader gave no answer');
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
    assert.equal(w.row(1)!.note, 'its commits could not be fetched');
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

  it('a change that was not read whole is read whole again at its next commit, never only the difference', async () => {
    for (const how of ['error', 'share']) {
      const second: ReviewTask[] = [];
      const pr = job(1, { files: how === 'error' ? many : ['src/a.ts', 'src/b.ts'] });
      const w = world([pr], {
        read: async (_p, task) => {
          if (task.head === sha('b')) {
            second.push(task);
            return yes;
          }
          if (task.only?.includes(pr.files[0]!) && (how === 'error' || task.only.length === 1))
            return { ...yes, verdict: 'CHANGES', findings: [wrong] };
          if (how === 'error') throw new Error('its commits could not be fetched');
          throw new NoVerdict('it needs more than its share', 600, [], true, true);
        },
      });
      await w.look();
      assert.equal(w.row(1)!.state, 'changes');
      pr.head = sha('b');
      await w.look();
      assert.equal(w.row(1)!.state, 'approved');
      assert.ok(
        second.every((t) => !t.since),
        `${how}: none was told that it was read before`,
      );
      if (how === 'error') assert.deepEqual(second.flatMap((t) => t.only ?? []).sort(), [...many].sort());
    }
  });

  it('why a part broke stays inside NERV: the comment on GitHub has fixed words and no path of this computer', async () => {
    let n = 0;
    const why = "its commits could not be fetched: fatal: '/invented/home/someone/repo' is no repository";
    const w = world([job(1, { files: many })], {
      read: async () => {
        if (++n === 1) return { ...yes, verdict: 'CHANGES', findings: [{ ...wrong, security: false }] };
        throw new Error(why);
      },
    });
    await w.look();
    assert.equal(w.comments.length, 1);
    assert.doesNotMatch(w.comments[0]!.body, /invented|someone|fatal/);
    assert.match(w.comments[0]!.body, /part of it could not be read/);
    assert.equal(w.row(1)!.note, why, 'the reason is kept on its row');
    assert.doesNotMatch(JSON.stringify(w.row(1)!.findings), /someone/);
  });

  it('what a review that was not read whole found is told to the next reader, to check', async () => {
    for (const older of [false, true]) {
      const pr = job(1, { files: older ? ['src/a.ts'] : many });
      let cut = !older;
      const last: ReviewTask[] = [];
      let n = 0;
      const w = world([pr], {
        read: async (_p, task) => {
          last.push(task);
          if (!cut) return yes;
          if (++n === 1) return { ...yes, verdict: 'CHANGES', findings: [wrong] };
          throw new Error('its commits could not be fetched');
        },
      });
      await w.look();
      if (older) {
        // A stop in a difference that was split is not built yet, so the row is marked as such a review leaves it.
        pr.head = sha('b');
        await w.look();
        w.db
          .prepare("UPDATE pr_reviews SET state='changes', partly=1, findings=? WHERE head=?")
          .run(JSON.stringify([wrong]), sha('b'));
      }
      cut = false;
      last.length = 0;
      pr.head = sha('c');
      await w.look();
      assert.ok(last.length);
      assert.equal(last[0]!.since?.head, older ? sha('a') : undefined);
      assert.deepEqual(last[0]!.known, [wrong]);
    }
  });

  it('how the parts meet is read after a no too, so the next commit needs only the difference', async () => {
    const w = world([job(1, { files: many })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        return task.only?.includes(many[0]!) ? { ...yes, verdict: 'CHANGES', findings: [wrong] } : yes;
      },
    });
    await w.look();
    assert.equal(w.tasks.filter((t) => t.joins).length, 1);
    assert.equal(w.row(1)!.state, 'changes');
  });

  it('what a reading used before an error of another kind counts, and the stricter of two same findings stays', async () => {
    let n = 0;
    const w = world([job(1, { files: ['src/a.ts', 'src/b.ts'] })], {
      read: async () => {
        if (++n === 1) throw new NoVerdict('it needs more than its share', 600, [], false, true);
        throw new Error('its commits could not be fetched');
      },
    });
    await w.look();
    assert.equal(w.row(1)!.tokens, 600);
    let k = 0;
    const v = await readInParts(
      async () => ({ ...yes, findings: [{ ...wrong, blocking: ++k === 2 }] }),
      5000,
      '/invented',
      { repo: 'alpha', pr: 1, title: '', class: 'design', head: sha('a'), from: sha('0'), model: 'x' },
      ['a/1', 'b/2'],
      [['a/1'], ['b/2']],
      { signal: new AbortController().signal, limitMs: 1000 },
    );
    assert.deepEqual([v.verdict, v.findings], ['CHANGES', [wrong]]);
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

  it('a second reading that passes its share is split by the files that changed since, like a first one', async () => {
    let n = 0;
    const w = world([job(1, { files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'] })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        if (++n === 2) throw new NoVerdict('it needs more than its share', 600, [], true, true);
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
    });
    await w.look();
    w.prs[0]!.head = sha('b');
    await w.look();
    const [second, ...parts] = w.tasks.slice(1);
    assert.equal(second!.since?.head, sha('a'));
    assert.equal(parts.length, 3); // the two halves, then the look at the joins
    assert.ok(parts.every((t) => t.since?.head === sha('a')));
    assert.deepEqual([...parts.slice(0, 2).flatMap((t) => t.only!)].sort(), [
      'src/a.ts',
      'src/b.ts',
      'src/c.ts',
      'src/d.ts',
    ]);
    assert.equal(w.row(1)!.state, 'approved');
  });

  it('a file that moved since the first reading is read at both its names, in the same half', async () => {
    let n = 0;
    const moved = { 'src/b.ts': 'old/z.ts', 'src/c.ts': 'old/a.ts' };
    const w = world([job(1, { files: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'], moved })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        if (++n === 2) throw new NoVerdict('it needs more than its share', 600, [], true, true);
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
    });
    await w.look();
    w.prs[0]!.head = sha('b');
    await w.look();
    assert.deepEqual(
      w.tasks.slice(2, 4).map((t) => t.only),
      [
        ['src/a.ts', 'src/b.ts', 'old/z.ts'],
        ['src/c.ts', 'old/a.ts', 'src/d.ts'],
      ],
    );
  });

  it('a commit that changes nothing since a reading is read whole, and does not fail', async () => {
    const w = world(jobs(1), {
      read: async (_p, task) => {
        w.tasks.push(task);
        if (task.since) throw new NoVerdict('it changes nothing', 0, [], true);
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
    });
    await w.look();
    w.prs[0]!.head = sha('b');
    await w.look();
    const last = w.tasks.at(-1)!;
    assert.equal(last.since, undefined);
    assert.equal(last.from, sha('0'));
    assert.equal(w.tasks.length, 3);
  });

  it('a second reading whose reader asks for the whole change is read whole, and does not fail', async () => {
    const w = world(jobs(1), {
      read: async (_p, task) => {
        w.tasks.push(task);
        if (task.since) throw new NoVerdict('the reader asked for the whole change', 500, [], true);
        return { verdict: 'APPROVE', findings: [], tokens: 1000, usage: [] };
      },
    });
    await w.look();
    w.prs[0]!.head = sha('b');
    await w.look();
    const last = w.tasks.at(-1)!;
    assert.equal(last.since, undefined);
    assert.equal(last.from, sha('0'));
    assert.equal(w.row(1)!.state, 'approved');
  });

  it('a large change read in parts is read in parts again when its next commit changes nothing', async () => {
    const w = world([job(1, { files: many })], {
      read: async (_p, task) => {
        w.tasks.push(task);
        if (task.since) throw new NoVerdict('it changes nothing', 0, [], true);
        // One reader of the whole change passes its share, as the first reading would have.
        if (!task.only && !task.joins) throw new NoVerdict('it needs more than its share', 600, [], true, true);
        const findings =
          w.state.answer === 'CHANGES'
            ? [{ where: 'src/a.ts:1', what: 'It is wrong.', blocking: true, security: false }]
            : [];
        return { verdict: w.state.answer as 'APPROVE' | 'CHANGES', findings, tokens: 1000, usage: [] };
      },
    });
    w.state.answer = 'CHANGES';
    await w.look();
    assert.equal(w.row(1)!.state, 'changes');
    const first = w.tasks.length;
    w.prs[0]!.head = sha('b');
    w.state.empty = [sha('b')];
    w.state.answer = 'APPROVE';
    await w.look();
    const again = w.tasks.slice(first).filter((t) => !t.since);
    assert.deepEqual([...again.flatMap((t) => t.only ?? [])].sort(), [...many].sort());
    assert.equal(again.at(-1)!.joins, true);
    assert.equal(w.row(1)!.state, 'approved');
  });

  it('a commit that changes nothing after a no is read with what the no asked for', async () => {
    const wrong = { where: 'src/a.ts:1', what: 'It is wrong.', blocking: true, security: false };
    for (const files of [undefined, many]) {
      const w = world([files ? job(1, { files }) : job(1)], {
        read: async (_p, task) => {
          w.tasks.push(task);
          if (task.since) throw new NoVerdict('it changes nothing', 0, [], true);
          const stands = w.tasks.length === 1 || task.known?.some((f) => f.what === wrong.what);
          return { verdict: stands ? 'CHANGES' : 'APPROVE', findings: stands ? [wrong] : [], tokens: 1000, usage: [] };
        },
      });
      await w.look();
      const first = w.tasks.length;
      w.prs[0]!.head = sha('b');
      w.state.empty = [sha('b')];
      await w.look();
      assert.ok(w.tasks.slice(first).some((t) => !t.since && t.known?.length));
      assert.equal(w.row(1)!.state, 'changes');
    }
  });

  it('the files between two commits count as GitHub lists them, a moved one once', async () => {
    const list = (count: number) =>
      filesBetween(
        async (args) =>
          Array.from({ length: count }, (_, i) =>
            args.at(-1)!.includes('previous_filename') ? JSON.stringify([`new/${i}`, `old/${i}`]) : `new/${i}`,
          ).join('\n'),
        'alpha',
        sha('a'),
        sha('b'),
      );
    assert.equal(await list(300), null);
    const files = await list(299);
    assert.equal(files?.length, 299);
    assert.equal(files!.flat().length, 598);
  });
});
