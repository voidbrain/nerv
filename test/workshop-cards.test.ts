// F-164-T34: a Workshop card names its repository by the manifest's icon (🚦 F-035-T03), served by the live index
// (coordinator:F-033-T11, `repos` on the work_graph answer), with the label for screen readers. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer } from '../src/live-index.ts';
import { repoMark } from '../src/workshop-cards.ts';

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
