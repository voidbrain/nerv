// F-169-T13 (owner 2026-12-06, "a status recap for all"): every step's panel opens with its state, what it waits on
// and the record's latest next action; the same one line on the card's hover title. Pure part. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { nextActionOf, recapLine, stepRecap, type RecapWords } from '../src/step-recap.ts';

type N = Parameters<typeof stepRecap>[0];
const node = (state: string, extra: Partial<N> = {}): N => ({
  state: state as N['state'],
  status: 'planned',
  ownerKind: null,
  dependsOn: [],
  block: null,
  ...extra,
});
const graph: Record<string, N> = {
  'alpha:F-001-T01': node('done', { status: 'closed' }),
  'alpha:F-001-T02': node('available', { ownerKind: 'decision' }),
  'beta:F-010-T01': node('locked', { status: 'implemented' }),
};
const of = (id: string) => graph[id];
const words: RecapWords = {
  state: { done: 'Done', verify: 'To verify', available: 'Available', waiting: 'Waiting', blocked: 'Blocked' },
  status: {
    done: 'Done',
    verify: 'To verify',
    owner: 'Your turn',
    ready: 'Ready',
    waiting: 'Waiting',
    blocked: 'Blocked',
    unknown: 'Not in the graph',
  },
  waitingOn: 'Waiting on',
  block: (b) => `Owner step ${b.id}`,
};
const label = (id: string) => id.replace('alpha:', '🚦 Alpha:').replace('beta:', 'Beta:');

describe('F-169-T13 the status recap', () => {
  it('names the state and the prerequisites not done yet, with where each stands', () => {
    const r = stepRecap(
      node('locked', { dependsOn: ['alpha:F-001-T01', 'alpha:F-001-T02', 'beta:F-010-T01', 'gamma:F-002-T01'] }),
      of,
    );
    assert.deepEqual(r, {
      state: 'waiting',
      waits: [
        { id: 'alpha:F-001-T02', status: 'owner' },
        { id: 'beta:F-010-T01', status: 'verify' },
        { id: 'gamma:F-002-T01', status: 'unknown' },
      ],
      block: null,
    });
    assert.equal(
      recapLine(r, words, label),
      'Waiting · Waiting on 🚦 Alpha:F-001-T02 (Your turn), Beta:F-010-T01 (To verify), gamma:F-002-T01 (Not in the graph)',
    );
  });

  it('says available, to verify and done in words, with nothing to wait on', () => {
    assert.equal(
      recapLine(stepRecap(node('available', { dependsOn: ['alpha:F-001-T01'] }), of), words, label),
      'Available',
    );
    assert.equal(recapLine(stepRecap(node('locked', { status: 'implemented' }), of), words, label), 'To verify');
    assert.equal(recapLine(stepRecap(node('done', { dependsOn: ['alpha:F-001-T02'] }), of), words, label), 'Done');
  });

  it('names the block a blocked chain reaches when no prerequisite of its own is open', () => {
    const r = stepRecap(node('blocked', { block: { kind: 'owner', id: 'alpha:F-001-T02' } }), of);
    assert.deepEqual(r.block, { kind: 'owner', id: 'alpha:F-001-T02' });
    assert.equal(recapLine(r, words, label), 'Blocked · Owner step alpha:F-001-T02');
  });
});

describe("F-169-T13 the record's latest next action", () => {
  it('takes the first entry of the Next action line as one sentence, without Markdown, with its day', () => {
    const md = [
      '### F-001',
      '',
      '**Next action / closure evidence:** 2026-12-06: F-001-T02 waits on `beta:F-010-T01` and [the plan](docs/x.md). Then more. 2026-12-05: older.',
      '**Next action / closure evidence:** 2026-11-01: an older line.',
    ].join('\n');
    assert.deepEqual(nextActionOf(md), {
      day: '2026-12-06',
      text: 'F-001-T02 waits on beta:F-010-T01 and the plan.',
    });
  });

  it('reads a line with no day, keeps a version number whole, cuts a long sentence and finds none when absent', () => {
    assert.deepEqual(nextActionOf('**Next action:** release 1.2.3 first'), { day: null, text: 'release 1.2.3 first' });
    const long = nextActionOf('**Next action:** ' + 'word '.repeat(100));
    assert.equal(long?.text.length, 280);
    assert.ok(long?.text.endsWith('…'));
    assert.equal(nextActionOf('### F-001\n\nNo next action here.'), null);
  });

  it('F-190-T01: reads a JSON-and-prose record: the first entry of its Notes, newest first', () => {
    const prose = [
      '# F-001',
      '',
      '## Issue',
      '',
      'Something is missing.',
      '',
      '## Notes',
      '',
      '2026-12-09: **F-001-T02** waits on `beta:F-010-T01`. Then the plan.',
      '',
      '2026-12-01: opened; first step F-001-T01.',
      '',
    ].join('\n');
    assert.deepEqual(nextActionOf(prose), { day: '2026-12-09', text: 'F-001-T02 waits on beta:F-010-T01.' });
    assert.equal(nextActionOf('# F-001\n\n## Issue\n\nNo notes.\n'), null);
    assert.equal(nextActionOf('# F-001\n\n## Notes\n\n## Other\n'), null);
  });
});
