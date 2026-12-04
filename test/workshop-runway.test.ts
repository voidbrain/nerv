// F-164-T31: the Workshop's runway panel, pure parts: the coordinator's `runway` answer (coordinator:F-033-T08) read
// in its contract shape, and the block and source problems the work_graph answer carries. Neutral invented data.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { readRunwayAnswer } from '../src/workshop-runway.ts';
import { readWorkGraphAnswer } from '../src/live-index.ts';

describe('F-164-T31 runway answer', () => {
  it('reads each repository runway, what has nothing to do and the unreadable sources', () => {
    assert.deepEqual(
      readRunwayAnswer({
        version: 1,
        unknown: [{ repo: 'gamma', message: 'no BACKLOG.md' }],
        runway: [
          {
            repo: 'alpha',
            agentHours: 3.5,
            atLeast: true,
            unestimated: ['alpha:F-001-T03'],
            blocks: [
              { kind: 'owner', id: 'alpha:F-001-T09' },
              { kind: 'record-blocked', id: 'alpha:F-002' },
              { kind: 'odd', id: 'x' },
            ],
            unblockOwnerHours: 0.5,
          },
          { repo: 'beta', agentHours: -1, atLeast: 'yes', unestimated: [], blocks: [], unblockOwnerHours: null },
        ],
        nothingToDo: [{ repo: 'beta', why: 'no open agent work' }],
      }),
      {
        runway: [
          {
            repo: 'alpha',
            agentHours: 3.5,
            atLeast: true,
            unestimated: ['alpha:F-001-T03'],
            blocks: [
              { kind: 'owner', id: 'alpha:F-001-T09' },
              { kind: 'record-blocked', id: 'alpha:F-002' },
            ],
            unblockOwnerHours: 0.5,
          },
          { repo: 'beta', agentHours: 0, atLeast: false, unestimated: [], blocks: [], unblockOwnerHours: 0 },
        ],
        nothingToDo: [{ repo: 'beta', why: 'no open agent work' }],
        unknown: [{ repo: 'gamma', reason: 'no BACKLOG.md' }],
      },
    );
  });

  it('refuses an answer with no runway list or a malformed repository', () => {
    assert.throws(() => readRunwayAnswer({ version: 1 }), /no runway/);
    assert.throws(() => readRunwayAnswer({ version: 1, runway: [{ repo: 7 }] }), /malformed/);
    assert.throws(() => readRunwayAnswer(null), /no runway/);
  });
});

describe('F-164-T31 work_graph nodes carry their block, the answer its source problems (coordinator:F-033-T08)', () => {
  const read = (extra: Record<string, unknown>, top: Record<string, unknown> = {}) =>
    readWorkGraphAnswer({
      version: 1,
      nodes: [{ id: 'alpha:F-001-T01', repo: 'alpha', state: 'blocked', ...extra }],
      edges: [],
      ...top,
    });
  it('reads the block a step reaches; an older index or a malformed block reads as none', () => {
    assert.deepEqual(read({ block: { kind: 'owner', id: 'alpha:F-001-T09' } }).nodes[0]!.block, {
      kind: 'owner',
      id: 'alpha:F-001-T09',
    });
    assert.equal(read({}).nodes[0]!.block, null);
    assert.equal(read({ block: { kind: 'later', id: 'x' } }).nodes[0]!.block, null);
  });
  it('reads the source problems; none when the index sends none', () => {
    assert.deepEqual(
      read({}, { sourceProblems: [{ repo: 'beta', message: 'docs/work/tasks/F-1.json: bad JSON' }] }).sourceProblems,
      [{ repo: 'beta', message: 'docs/work/tasks/F-1.json: bad JSON' }],
    );
    assert.deepEqual(read({}).sourceProblems, []);
  });
});
