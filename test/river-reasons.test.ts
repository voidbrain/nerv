// F-238-T11 (the owner, 2026-12-22: "show on each line its one on hover", "will be not legend but motivation"): why each
// line of the River is there, from what NERV knows; what it does not know is null, never a guess. Invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { riverPlan } from '../src/batch-river.ts';
import type { BoardLander } from '../src/landing-board.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import {
  backReason,
  failedWhy,
  landerReasons,
  needReasons,
  reasonLine,
  startReason,
  waitsNote,
  waitsThrough,
} from '../src/river-reasons.ts';
import type { ReasonWords } from '../src/river-reasons.ts';
import { messages } from '../web/src/i18n.ts';

const en = messages.en;
const it_ = messages.it;
const of = (id: string) => ({ id: id.slice(id.indexOf(':') + 1), title: `Invented ${id.slice(-3)}` });

describe('F-238-T11 the reasons at the River’s lines', () => {
  it('the plan names the pairs of steps that make a batch wait, without the done ones', () => {
    const id = (n: number) => `alpha:F-001-T${String(n).padStart(2, '0')}`;
    const { nodes } = readWorkGraphAnswer({
      version: 1,
      nodes: Array.from({ length: 21 }, (_, i) => ({
        id: id(i + 1),
        repo: 'alpha',
        stepId: id(i + 1).slice(6),
        parent: 'F-001',
        kind: 'step',
        title: `Invented step ${i + 1}`,
        status: i === 1 ? 'closed' : 'planned',
        state: i === 1 ? 'done' : i === 20 ? 'locked' : 'available',
        agentReady: i !== 20,
        areas: ['core'],
        area: 'core',
        agentHours: 1,
        remainingHours: i === 1 ? 0 : 1,
        dependsOn: i === 20 ? [id(1), id(2), id(12)] : [],
        placement: i + 1,
        source: { file: `docs/work/tasks/F-001-T${i + 1}.json`, url: null },
      })),
      edges: [],
      repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
    });
    const plan = riverPlan(nodes, { queues: 2 });
    const waiting = plan.find((b) => b.steps.some((s) => s.id === id(21)))!;
    assert.deepEqual(
      waiting.needs.map((n) => [n.step, n.needs]),
      [
        [id(21), id(1)],
        [id(21), id(12)],
      ],
    );
    assert.deepEqual([...new Set(waiting.needs.map((n) => n.batch))].sort(), [...waiting.dependsOn].sort());
  });

  it('a waiting batch: which step needs which, two named and the rest counted', () => {
    const needs = [1, 2, 3].map((n) => ({ step: `a:S-0${n}`, needs: `b:T-0${n}`, batch: 'q2-b1' }));
    assert.deepEqual(needReasons({ needs: needs.slice(0, 1) }, 'Q-01·2', of, en), {
      'q2-b1': 'Q-01·2 waits: S-01 needs T-01 (Invented -01), not done yet',
    });
    // Two by their IDs, so that no pair is cut (the coordinator on the first picture, 2026-12-22).
    assert.deepEqual(needReasons({ needs: needs.slice(0, 2) }, 'Q-01·2', of, it_), {
      'q2-b1': 'Q-01·2 aspetta: S-01 ha bisogno di T-01; S-02 ha bisogno di T-02, non ancora fatti',
    });
    assert.deepEqual(needReasons({ needs }, 'Q-01·2', of, en), {
      'q2-b1': 'Q-01·2 waits: S-01 needs T-01; S-02 needs T-02 + 1 more, not done yet',
    });
    // Two lines of the tip in a wide font too (#2494 on Linux): whole pairs that fit, at least one, then the count.
    const real = [1, 2, 3].map((n) => ({ step: `a:F-001-T2${n}`, needs: 'b:F-001-T15', batch: 'q2-b1' }));
    for (const words of [it_, en])
      for (const n of [1, 2, 3]) {
        const why = needReasons({ needs: real.slice(0, n) }, 'Q-03·12', of, words)['q2-b1']!;
        assert.ok(why.length <= 84, `${why.length}: ${why}`);
        assert.match(why, /F-001-T21 \S.* F-001-T15/);
      }
    assert.deepEqual(needReasons({ needs: real }, 'Q-03·2', of, it_), {
      'q2-b1': 'Q-03·2 aspetta: F-001-T21 ha bisogno di F-001-T15 + 2 altri, non ancora fatti',
    });
    const long = (id: string) => ({ id, title: 'A very long invented title '.repeat(4) });
    const said = needReasons({ needs: needs.slice(0, 1) }, 'Q-01·2', long, en)['q2-b1']!;
    assert.match(said, /…\), not done yet$/);
    assert.ok(said.length <= 84, said);
    // A step in no batch yet: its line says the same, without a batch.
    assert.deepEqual(needReasons({ needs: needs.slice(0, 1) }, null, of, it_), {
      'q2-b1': 'S-01 ha bisogno di T-01 (Invented -01), non ancora fatto',
    });
    assert.deepEqual(needReasons({ needs: [] }, 'Q-01·2', of, en), {});
  });

  it('F-238-T13: a wait that follows from another batch is said with that batch, the lines drawn first', () => {
    const batch = (id: string, ...dependsOn: string[]) => {
      const [queue, round] = id.split('.').map(Number) as [number, number];
      return { id, queue, round, dependsOn };
    };
    const label = (id: string) => `Q-0${id.replace('.', '·')}`;
    // Q-01·4 comes after Q-01·3, which waits on the three; Q-02·2 needs one itself and one through Q-03·1.
    const plan = [
      batch('1.1'),
      batch('2.1'),
      batch('3.1', '4.1'),
      batch('4.1'),
      batch('1.3', '3.1', '2.1', '4.1'),
      batch('2.2', '4.1', '3.1'),
      batch('1.4', '4.1', '2.1', '3.1'),
    ];
    const note = (id: string, words: ReasonWords, through = true) =>
      waitsNote(id, plan, label, words, through ? waitsThrough(plan) : null);
    assert.equal(note('1.4', en), 'waits on Q-04·1, Q-02·1, Q-03·1 through Q-01·3');
    assert.equal(note('1.4', it_), 'aspetta Q-04·1, Q-02·1, Q-03·1 tramite Q-01·3');
    assert.equal(note('2.2', en), 'waits on Q-03·1; Q-04·1 through Q-03·1');
    assert.equal(note('1.3', en), 'waits on Q-03·1, Q-02·1; Q-04·1 through Q-03·1');
    // Without the lines the card names them as before.
    assert.equal(note('2.2', en, false), 'waits on Q-04·1, Q-03·1');
    assert.equal(note('1.1', en), null);
    // More than two lines hold in a wide font: fewer batches are named, "through" stays.
    const many = [
      ...['2.1', '3.1', '4.1', '5.1', '6.1'].map((id) => batch(id)),
      batch('2.2', '5.1', '3.1', '6.1', '4.1'),
      batch('1.4', '2.2', '5.1', '2.1', '3.1', '6.1', '4.1'),
    ];
    const long = (words: ReasonWords, through = true) =>
      waitsNote('1.4', many, label, words, through ? waitsThrough(many) : null);
    assert.equal(long(en), 'waits on Q-02·2; Q-05·1 + 4 others through Q-02·2');
    assert.equal(long(it_), 'aspetta Q-02·2; Q-05·1 + 4 altri tramite Q-02·2');
    assert.equal(long(en, false), 'waits on Q-02·2, Q-05·1, Q-02·1, Q-03·1, Q-06·1, Q-04·1');
    // F-238-T14: the whole of it, for the hover and the popover.
    assert.equal(
      waitsNote('1.4', many, label, en, waitsThrough(many), true),
      'waits on Q-02·2; Q-05·1, Q-02·1, Q-03·1, Q-06·1, Q-04·1 through Q-02·2',
    );
    // What is counted at the end goes another way: a semicolon keeps it apart from "through".
    const apart = [
      ...['2.1', '3.1', '4.1'].map((id) => batch(id)),
      batch('1.2', '2.1', '4.1'),
      batch('3.2', '1.2'),
      batch('4.3', '1.2', '2.1', '3.2'),
    ];
    for (const [words, end] of [
      [en, '; + 1 other'],
      [it_, '; + 1 altro'],
    ] as const) {
      const said = waitsNote('4.3', apart, label, words, (_, from) =>
        from === '1.2' ? null : from === '2.1' ? '1.2' : '2.1',
      );
      assert.ok(said!.endsWith(end), said!);
    }
    // With no room for any "through", those with a line are named and the rest counted.
    const three = [
      ...['2.1', '3.1', '4.1'].map((id) => batch(id)),
      batch('5.1', '2.1'),
      batch('6.1', '3.1'),
      batch('1.4', '5.1', '6.1', '2.1', '3.1', '4.1'),
    ];
    assert.equal(waitsNote('1.4', three, label, en, waitsThrough(three)), 'waits on Q-05·1, Q-06·1, Q-04·1 + 2 others');
    // Two batches that need steps of each other: neither is left out.
    const round = [batch('1.1', '2.1'), batch('2.1', '1.1')];
    assert.equal(waitsNote('1.1', round, label, en, waitsThrough(round)), 'waits on Q-02·1');
    assert.equal(waitsNote('2.1', round, label, en, waitsThrough(round)), 'waits on Q-01·1');
  });

  it('a queue’s next batch: when it starts, or what holds the queue', () => {
    assert.equal(startReason('Q-01·1', { hold: null, time: '14:00' }, en), 'starts when Q-01·1 ends, about 14:00');
    assert.equal(startReason('Q-01·1', { hold: null, time: null }, it_), 'parte quando finisce Q-01·1');
    assert.equal(
      startReason('Q-01·1', { hold: 'paused', time: '14:00' }, en),
      'starts after Q-01·1; the queue is held now: paused',
    );
  });

  it('work that goes back: the checks, the first finding, why it was skipped; null when not known', () => {
    assert.equal(
      backReason('failed', '#17', ['browser 3', 'lint', 'unit'], en),
      '#17 failed: browser 3, lint + 1 more',
    );
    // F-238-T12: a failed check with its test, a check from the next by a semicolon then
    const checks = [{ name: 'browser 3', test: 'the list shows its rows' }, { name: 'lint' }];
    assert.equal(failedWhy([checks[1]!, { name: 'unit' }], en), 'lint, unit');
    assert.equal(failedWhy(checks, en), 'browser 3, the list shows its rows; lint');
    assert.equal(
      backReason('failed', '#17', failedWhy(checks.slice(0, 1), it_), it_),
      '#17 non passa: browser 3, the list shows its rows',
    );
    assert.equal(backReason('sent-back', '#18', 'The test\n  is missing', en), '#18 sent back: The test is missing');
    assert.equal(
      backReason('moved', 'F-001-T13', 'aspetta una risposta', it_),
      'F-001-T13 spostato: aspetta una risposta',
    );
    for (const none of [null, undefined, '', '  ', []]) assert.equal(backReason('moved', 'x', none, en), null);
  });

  it('is one short line with no secret in it', () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`;
    assert.doesNotMatch(backReason('moved', 'x', `token=${secret}`, en)!, /a1B2/);
    assert.equal(reasonLine('word '.repeat(90))!.length <= 200, true);
    assert.match(reasonLine('word '.repeat(90))!, /…$/);
  });

  it('a lander: which PRs of each queue wait and for what, and what its train carries', () => {
    const lander: BoardLander = {
      repo: 'beta',
      queues: [1, 2, 3],
      queuesOf: new Map([
        [11, [1]],
        [12, [1, 2]],
        [13, [3]],
      ]),
      waiting: [
        { number: 11, title: null, why: 'checks 9 of 14', state: 'running' },
        { number: 12, title: null, why: 'in review', state: 'waiting' },
      ],
      trains: [],
      noTrainReason: '1 PR waits for its checks',
    };
    const said = landerReasons(lander, en);
    assert.deepEqual(
      [...said.queues],
      [
        [1, '#11: checks 9 of 14 · #12: in review'],
        [2, '#12: in review'],
      ],
    );
    assert.equal(said.train, '1 PR waits for its checks');
    const train = { number: 20, members: [13] } as unknown as BoardLander['trains'][number];
    const riding = landerReasons({ ...lander, trains: [train] }, en);
    assert.equal(riding.queues.get(3), '#13: in train #20');
    assert.equal(riding.train, 'train #20 carries #13');
  });
});
