// B-445-T05: the join. The real freeze (readQueueNext, as POST /api/queues/N/next runs it for the supervisor and the
// CLI) reads each candidate repository's open PRs and passes the steps they name (title or head branch) to
// QueueStore.next, which leaves them out and names the PR in the freeze note; an open PR that changes only docs/ (a
// records PR planning the step) names nothing. Invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { fingerprint } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { ShippedReader } from '../src/shipped-work.ts';
import { Store } from '../src/store.ts';

const T = (n: number) => `alpha:B-001-T0${n}`;
const at = new Date('2030-01-08T10:00:00Z');
const GRAPH = {
  version: 1,
  snapshot: '2030-01-08T09:00:00.000Z',
  nodes: [1, 2, 3].map((n) => ({
    id: T(n),
    repo: 'alpha',
    parent: 'B-001',
    title: `Invented ${T(n)}`,
    state: n === 1 ? 'done' : 'available',
    areas: ['core'],
    remainingHours: 1,
    placement: n,
  })),
  edges: [],
  repos: [{ id: 'alpha', emoji: null, label: 'Alpha' }],
};
const WORK_GRAPH = {
  name: 'work_graph',
  description: 'Invented work_graph.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: true },
  annotations: { readOnlyHint: true, destructiveHint: false },
};
const toolsProcess = () => ({ call: async () => ({ structured: GRAPH }) }) as unknown as ProcessClient;

describe('B-445-T05 the freeze reads open PRs', () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  function closedQueue(): { home: string; store: Store } {
    const home = mkdtempSync(join(tmpdir(), 'nerv-verify-close-'));
    roots.push(home);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [{ id: 'coordinator', url: 'http://127.0.0.1:9/mcp' }],
          grants: [
            {
              server: 'coordinator',
              tool: 'work_graph',
              effect: 'read',
              eva: '00',
              fingerprint: fingerprint(WORK_GRAPH),
            },
          ],
        },
      }),
    );
    const store = new Store(databasePath(home), undefined, { home });
    const q = store.queues();
    q.freeze(1, [T(1)], at);
    q.progress(1, T(1), { state: 'done', pr: 11 });
    q.sweep(1, 'done', 'records PR 12');
    q.report(
      1,
      '## Landed\nInvented PR 11.\n## Failed\nNone.\n## Waiting on the owner\nNone.\n## Next batch\nFrozen.\n',
    );
    return { home, store };
  }

  it('a step an open code PR names by its branch is left out with the PR in the note; a records-only PR does not count', async () => {
    const { home, store } = closedQueue();
    const shipped = new ShippedReader(async (args) =>
      args.includes('open')
        ? JSON.stringify([
            {
              number: 2042,
              title: 'Invented fix',
              body: '',
              headRefName: 'coding/b-001-t02-4afe84b4',
              files: [{ path: 'src/a.ts' }],
            },
            {
              number: 2043,
              title: 'B-001-T03: plan it',
              body: '',
              headRefName: 'records',
              files: [{ path: 'docs/x.md' }],
            },
          ])
        : '[]',
    );
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
      assert.equal(r.frozen, true);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [T(3)],
      );
      assert.match(r.note, /alpha:B-001-T02 taken: open PR #2042 names it/);
    } finally {
      store.close();
    }
  });

  it("B-516-T01: a coding job's PR takes its step though it changes only docs/", async () => {
    const { home, store } = closedQueue();
    const shipped = new ShippedReader(async (args) =>
      args.includes('open')
        ? JSON.stringify([
            {
              number: 2044,
              title: 'B-001-T02: coding job',
              body: '',
              headRefName: 'coding/b-001-t02-4afe84b4',
              files: [{ path: 'docs/x.md' }],
            },
          ])
        : '[]',
    );
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [T(3)],
      );
      assert.match(r.note, /alpha:B-001-T02 taken: open PR #2044 names it/);
    } finally {
      store.close();
    }
  });

  it('B-516-T06: a step whose own file an open code PR changes is left out; a cut file list is said in the note', async () => {
    const own = { path: 'docs/work/tasks/B-001-T02.json' };
    const docs = Array.from({ length: 100 }, (_, i) => ({ path: `docs/a/${String(i).padStart(3, '0')}.md` }));
    for (const [pr, frozen, note] of [
      [{ files: [own, { path: 'src/a.ts' }] }, [T(3)], /alpha:B-001-T02 taken: open PR #2045 names it/],
      [{ files: [own] }, [T(2), T(3)], null],
      [{ files: docs, changedFiles: 101 }, [T(2), T(3)], /PR #2045 of alpha changes more files than GitHub lists/],
    ] as const) {
      const { home, store } = closedQueue();
      const open = [{ number: 2045, title: 'B-001: invented', body: '', headRefName: 'fix/x', ...pr }];
      const shipped = new ShippedReader(async (args) => (args.includes('open') ? JSON.stringify(open) : '[]'));
      try {
        const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
        assert.deepEqual(
          r.batch!.steps.map((s) => s.step),
          frozen,
        );
        if (note) assert.match(r.note, note);
        else assert.doesNotMatch(r.note, /2045/);
      } finally {
        store.close();
      }
    }
  });

  it('B-516-T04: with more open PRs than one read gives, a step in a PR it read stays out and the note says the list was cut', async () => {
    for (const [total, cut] of [
      [60, false],
      [230, true],
    ] as const) {
      const { home, store } = closedQueue();
      const shipped = new ShippedReader(async (args) =>
        args.includes('open')
          ? JSON.stringify(
              Array.from({ length: total }, (_, i) => ({
                number: 3000 - i,
                // The 51st PR names the step.
                title: i === 50 ? 'B-001-T02: invented' : `Invented ${i}`,
                body: '',
                headRefName: 'x',
                files: [{ path: 'src/a.ts' }],
              })).slice(0, Number(args[args.indexOf('--limit') + 1])),
            )
          : '[]',
      );
      try {
        const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
        assert.deepEqual(
          r.batch!.steps.map((s) => s.step),
          [T(3)],
        );
        assert.match(r.note, /alpha:B-001-T02 taken: open PR #2950 names it/);
        if (cut) assert.match(r.note, /open PR list of alpha was cut at 200: .*not checked against the PRs after them/);
        else assert.doesNotMatch(r.note, /cut at/);
        assert.doesNotMatch(r.note, /could not be read/);
      } finally {
        store.close();
      }
    }
  });
});
