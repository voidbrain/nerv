// B-445-T07 (folded into B-445-T02's PR): the join. The real freeze (readQueueNext, as POST /api/queues/N/next runs it)
// reads merged work for the repositories of the steps it may freeze and passes it to QueueStore.next, so a step a
// merged PR names is frozen as verify-and-close; a repository whose merged work cannot be read freezes its steps as
// normal jobs and the note says so. ShippedReader drops PRs that change only docs/ (records ship nothing). Invented data.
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

describe('B-445-T07 the freeze reads merged work', () => {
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

  it('a step a merged code PR names is frozen as verify-and-close; a records-only PR does not count', async () => {
    const { home, store } = closedQueue();
    const asked: string[][] = [];
    const shipped = new ShippedReader(async (args) => {
      asked.push(args);
      // B-445-T05: the freeze reads open PRs too; none is open here.
      if (args.includes('open')) return '[]';
      return JSON.stringify([
        {
          number: 8,
          title: 'B-001-T02: the invented fix',
          body: '',
          headRefName: 'b-001-t02',
          files: [{ path: 'src/a.ts' }],
        },
        { number: 9, title: 'B-001-T03: name #9', body: '', headRefName: 'records', files: [{ path: 'docs/x.md' }] },
      ]);
    });
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
      assert.equal(r.frozen, true);
      const brief = (id: string) => r.batch!.steps.find((s) => s.step === id)?.brief;
      assert.match(brief(T(2)) ?? '', /^verify and close: PR #8 names it/);
      assert.equal(brief(T(3)), undefined);
      assert.ok(asked.some((a) => a.includes('repo=alpha') && a.some((v) => v.includes('states:MERGED'))));
    } finally {
      store.close();
    }
  });

  it('F-223-T11: a step a live lane holds as the freeze is made is left out, with the reason in the note', async () => {
    const { home, store } = closedQueue();
    const shipped = new ShippedReader(async () => '[]');
    try {
      const r = await readQueueNext(
        { home, toolsProcess, shipped },
        store.queues(),
        1,
        [],
        false,
        () => null,
        () => [T(2)],
      );
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [T(3)],
      );
      assert.match(r.note, /taken: a lane holds it/);
    } finally {
      store.close();
    }
  });

  it('B-445-T09: open PRs that cannot be read let the freeze go ahead, with the note that they could not be read', async () => {
    const { home, store } = closedQueue();
    const shipped = new ShippedReader(async (args) => {
      if (args.includes('open')) throw new Error('invented: rate limited');
      return '[]';
    });
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
      assert.equal(r.frozen, true);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [T(2), T(3)],
      );
      assert.match(r.note, /open PRs of alpha could not be read.*not checked against them/);
      assert.doesNotMatch(r.note, /merged work of alpha could not be read/);
    } finally {
      store.close();
    }
  });

  it('merged work that cannot be read freezes the steps as normal jobs and says so in the note', async () => {
    const { home, store } = closedQueue();
    const shipped = new ShippedReader(async () => {
      throw new Error('invented: gh is not signed in');
    });
    try {
      const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
      assert.equal(r.frozen, true);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.brief),
        [undefined, undefined],
      );
      assert.match(r.note, /merged work of alpha could not be read.*normal jobs/);
    } finally {
      store.close();
    }
  });
});
