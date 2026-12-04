// F-164-T34: a Workshop card names its repository by the manifest's icon (🚦 F-035-T03), served by the live index
// (coordinator:F-033-T11, `repos` on the work_graph answer), with the label for screen readers. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { repoMark, startsAfter } from '../src/workshop-cards.ts';

describe('F-164-T34 repository marks on cards', () => {
  const read = (top: Record<string, unknown>) => readWorkGraphAnswer({ version: 1, nodes: [], edges: [], ...top });

  it('reads the repositories with icon and label; an older index sends none', () => {
    assert.deepEqual(
      read({
        repos: [
          { id: 'alpha', emoji: '🚦', label: 'Alpha' },
          { id: 'beta', emoji: null, label: 'Beta' },
          { id: 'gamma', emoji: 'far too long to be an icon', label: '' },
          { id: 7 },
        ],
      }).repos,
      [
        { id: 'alpha', emoji: '🚦', label: 'Alpha' },
        { id: 'beta', emoji: null, label: 'Beta' },
        { id: 'gamma', emoji: null, label: 'gamma' },
      ],
    );
    assert.deepEqual(read({}).repos, []);
  });

  it('marks a card with the icon, else the label, else the id; the label is always the name read aloud', () => {
    const repos = [
      { id: 'alpha', emoji: '🚦', label: 'Alpha' },
      { id: 'beta', emoji: null, label: 'Beta' },
    ];
    assert.deepEqual(repoMark(repos, 'alpha'), { mark: '🚦', name: 'Alpha' });
    assert.deepEqual(repoMark(repos, 'beta'), { mark: 'Beta', name: 'Beta' });
    assert.deepEqual(repoMark(repos, 'gamma'), { mark: 'gamma', name: 'gamma' });
  });
});

// F-164-T35: "Starts after XX h": the unfinished hours on a step's longest chain of prerequisites, served by the live
// index (coordinator:F-033-T12); a Ready step can start now.
describe('F-164-T35 when a step can start', () => {
  const node = (n: Record<string, unknown>) =>
    readWorkGraphAnswer({ version: 1, nodes: [{ id: 'alpha:F-001-T02', repo: 'alpha', ...n }], edges: [] }).nodes[0]!;

  it('reads the earliest start; an older index sends none', () => {
    const n = node({ state: 'locked', earliestStart: 6.5, earliestStartAtLeast: true });
    assert.deepEqual([n.earliestStart, n.earliestStartAtLeast], [6.5, true]);
    const old = node({ state: 'locked' });
    assert.deepEqual([old.earliestStart, old.earliestStartAtLeast], [null, false]);
  });

  it('a Ready step starts now, a waiting one after its hours, a done one or an unknown start shows nothing', () => {
    assert.deepEqual(startsAfter(node({ state: 'available', earliestStart: 0 })), { now: true });
    assert.deepEqual(startsAfter(node({ state: 'locked', earliestStart: 6.5 })), {
      now: false,
      hours: 6.5,
      atLeast: false,
    });
    assert.deepEqual(startsAfter(node({ state: 'blocked', earliestStart: 2, earliestStartAtLeast: true })), {
      now: false,
      hours: 2,
      atLeast: true,
    });
    assert.equal(startsAfter(node({ state: 'done', earliestStart: null })), null);
    assert.equal(startsAfter(node({ state: 'locked' })), null);
  });
});
