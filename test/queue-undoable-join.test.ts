// B-467-T01: the join. The real freeze (readQueueNext, as POST /api/queues/N/next runs it) reads each ready step's task
// file from its configured repository's origin default branch (a real git repository here), leaves out a step a job
// cannot finish with the reason in the note, keeps it out while the task file is unchanged, and freezes it once the
// task file changes so the rule no longer applies. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { databasePath } from '../src/config.ts';
import { fingerprint } from '../src/mcp.ts';
import type { ProcessClient } from '../src/process-client.ts';
import { readQueueNext } from '../src/runtime-tools.ts';
import { ShippedReader } from '../src/shipped-work.ts';
import { Store } from '../src/store.ts';

const STEP = 'alpha:B-001-T02';
const GRAPH = {
  version: 1,
  snapshot: '2030-01-08T09:00:00.000Z',
  nodes: [
    {
      id: STEP,
      repo: 'alpha',
      parent: 'B-001',
      title: 'Invented step',
      state: 'available',
      areas: ['core'],
      remainingHours: 1,
      placement: 1,
    },
  ],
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
const shipped = new ShippedReader(async () => '[]');

// codingRepos takes a POSIX absolute path, as the other queue joins do.
describe('B-467-T01 the freeze reads task files', { skip: process.platform === 'win32' }, () => {
  const roots: string[] = [];
  after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

  it('leaves the step out while its task file is unchanged, and freezes it once the task file changes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nerv-undoable-'));
    roots.push(root);
    const repo = join(root, 'alpha');
    mkdirSync(join(repo, 'docs/work/tasks'), { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', [
        '-C',
        repo,
        '-c',
        'user.name=Invented',
        '-c',
        'user.email=invented@example.invalid',
        ...args,
      ]);
    git('init', '-q', '-b', 'main');
    const commit = (acceptance: string) => {
      writeFileSync(
        join(repo, 'docs/work/tasks/B-001-T02.json'),
        JSON.stringify({ id: 'B-001-T02', title: 'Invented step', category: 'code', acceptance: [acceptance] }),
      );
      git('add', '-A');
      git('commit', '-q', '-m', 'invented');
      git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    };
    commit('🧑 Owner question first: (a) or (b)?');
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        codingRepos: [{ id: 'alpha', localPath: repo, defaultBranch: 'main' }],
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
    try {
      for (let i = 0; i < 2; i++) {
        const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
        assert.equal(r.frozen, false);
        assert.match(r.note, /alpha:B-001-T02 left out: needs an owner decision or approval first/);
      }
      commit('Owner question answered 2030-01-08: (a). A failing test first, then the fix');
      const r = await readQueueNext({ home, toolsProcess, shipped }, store.queues(), 1);
      assert.equal(r.frozen, true);
      assert.deepEqual(
        r.batch!.steps.map((s) => s.step),
        [STEP],
      );
    } finally {
      store.close();
    }
  });
});
