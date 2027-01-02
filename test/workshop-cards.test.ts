// F-164-T34: a Workshop card names its repository by the manifest's icon (🚦 F-035-T03), served by the live index
// (coordinator:F-033-T11, `repos` on the work_graph answer), with the label for screen readers. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readWorkGraphAnswer, type WorkGraphNodeState } from '../src/live-index.ts';
import { hoursBefore, repoMark, slackOf, startsAfter, toVerify } from '../src/workshop-cards.ts';
import { kanbanColumn } from '../web/src/work-graph-layout.ts';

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

  it('F-185-T69: a step that only a session does names no hours of work before it, since no queue starts it', () => {
    const waits = node({ state: 'locked', earliestStart: 6.5 });
    assert.deepEqual(hoursBefore(waits), { hours: 6.5, atLeast: false });
    assert.equal(hoursBefore({ ...waits, worker: 'session' }), null);
    assert.equal(hoursBefore(node({ state: 'locked', earliestStart: 0 })), null);
    assert.equal(hoursBefore(node({ state: 'available', earliestStart: 0 })), null);
  });
});

describe('F-164-T59 steps that only wait for verification', () => {
  const step = (
    status: string,
    state: WorkGraphNodeState = 'available',
    prs: { number: number; state: string | null; ci: null }[] = [],
  ) => ({
    id: 'alpha:F-001-T01',
    status,
    state,
    prs,
    claim: null,
    earliestStart: 0,
    earliestStartAtLeast: false,
  });

  it('an implemented step that is not done is to verify; a planned, closed or verified one is not', () => {
    assert.equal(toVerify(step('implemented')), true);
    assert.equal(toVerify(step('Implemented', 'locked')), true);
    assert.equal(toVerify(step('planned')), false);
    assert.equal(toVerify(step('implemented', 'done')), false);
  });

  it('a step to verify never reads as ready to start', () => {
    assert.equal(startsAfter(step('implemented')), null);
    assert.deepEqual(startsAfter(step('planned')), { now: true });
  });

  it('Kanban: its own To verify column; an open PR still reads In PR', () => {
    assert.equal(kanbanColumn(step('implemented'), new Set()), 'verify');
    assert.equal(
      kanbanColumn(step('implemented', 'available', [{ number: 7, state: 'open', ci: null }]), new Set()),
      'pr',
    );
    assert.equal(kanbanColumn(step('planned'), new Set()), 'planned');
  });
});

// F-164-T77 (owner 2026-12-05, "(slack gone?)"): a card says how long the step can wait, or that it is on the critical
// path, from work_graph's node.slack and onCriticalPath.
describe('F-164-T77 slack on the card', () => {
  const node = (n: Record<string, unknown>) =>
    readWorkGraphAnswer({ version: 1, nodes: [{ id: 'alpha:F-001-T02', repo: 'alpha', ...n }], edges: [] }).nodes[0]!;

  it('a step off the critical path can wait its slack; one on it, or with no slack, is critical; done or unknown shows nothing', () => {
    assert.deepEqual(slackOf(node({ state: 'available', slack: 10 })), { critical: false, hours: 10 });
    assert.deepEqual(slackOf(node({ state: 'locked', slack: 4, onCriticalPath: true })), { critical: true });
    assert.deepEqual(slackOf(node({ state: 'locked', slack: 0 })), { critical: true });
    assert.equal(slackOf(node({ state: 'done', slack: 3 })), null);
    assert.equal(slackOf(node({ state: 'available' })), null);
  });
});

describe('F-168-T01 project display names', () => {
  it('names a ref by its project label, an unknown project and a bare ID as given', async () => {
    const { refName } = await import('../src/workshop-cards.ts');
    const repos = [{ id: 'nerv', emoji: '𖣂', label: 'NERV' }];
    assert.equal(refName(repos, 'nerv:F-001'), 'NERV:F-001');
    assert.equal(refName(repos, 'zeta:F-003-T01'), 'zeta:F-003-T01');
    assert.equal(refName(repos, 'F-001'), 'F-001');
  });
});

describe('B-295 a reference reads as its project icon and name, then the ID', () => {
  it('🚦 Coordinator:B-020-T01, the name alone when the project has no icon, an unknown project as given', async () => {
    const { refLabel } = await import('../src/workshop-cards.ts');
    const repos = [
      { id: 'coordinator', emoji: '🚦', label: 'Coordinator' },
      { id: 'alpha', emoji: null, label: 'Alpha' },
    ];
    assert.equal(refLabel(repos, 'coordinator:B-020-T01'), '🚦 Coordinator:B-020-T01');
    assert.equal(refLabel(repos, 'alpha:F-001-T01'), 'Alpha:F-001-T01');
    assert.equal(refLabel(repos, 'zeta:F-003-T01'), 'zeta:F-003-T01');
    assert.equal(refLabel(repos, 'F-001'), 'F-001');
  });
});
