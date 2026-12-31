import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readStallInput, type StallSources } from '../src/stall-watch.ts';
import { Store } from '../src/store.ts';

type Graph = Awaited<ReturnType<StallSources['graph']>>;

test("B-653: while GitHub's limit is short the stall watch asks for no pull request, and a refusal ends the round", async (t) => {
  const store = new Store(':memory:');
  const lockDir = mkdtempSync(join(tmpdir(), 'nerv-no-locks-'));
  t.after(() => {
    store.close();
    rmSync(lockDir, { recursive: true, force: true });
  });
  const asked: string[] = [];
  const read = async (over: Partial<StallSources>) => {
    const repos = [{ id: 'alpha' }, { id: 'beta' }];
    const sources: StallSources = {
      db: store.db,
      graph: async () => ({ state: 'ready', graph: { repos, nodes: [] } }) as unknown as Graph,
      jobs: async () => [],
      health: async () => ({ state: 'ready', projects: [] }),
      queueAgents: () => [],
      settings: () => ({}),
      allowlist: () => ['alpha', 'beta'],
      lockDir,
      alive: () => false,
      log: () => {},
      ...over,
    };
    return [...((await readStallInput(sources, new Date(), 'UTC')).green ?? [])];
  };
  const refused = async (repo: string): Promise<number[]> => {
    asked.push(repo);
    throw Object.assign(new Error('Command failed'), { stderr: 'GraphQL: API rate limit already exceeded' });
  };
  const unread = [
    ['alpha', null],
    ['beta', null],
  ];
  assert.deepEqual(await read({ green: refused, spare: async () => false }), unread, 'unread, so its notices stay');
  assert.equal(asked.length, 0);
  assert.deepEqual(await read({ green: refused, spare: async () => true }), unread);
  assert.deepEqual(asked, ['alpha'], 'the next one would be refused as well');
});
