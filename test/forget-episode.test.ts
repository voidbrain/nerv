import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { builtinTools } from '../src/executors.ts';

const episode = (summary: string) => ({
  since: '2030-01-01T00:00:00Z',
  until: '2030-01-02T00:00:00Z',
  summary,
  exchanges: 2,
  proposed: 0,
});

test('B-443-T02: a forgotten episode leaves recall and the recallable list, keeps its history and can be restored', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-forget-episode-'));
  const store = new Store(join(dir, 'nerv.sqlite'));
  try {
    const m = store.memory;
    const e = m.saveEpisode(episode('The fixture drone crashed on the bridge.'));
    assert.equal(m.recallEpisodes('fixture drone crashed').length, 1);
    assert.deepEqual(
      m.recallableEpisodes().map((x) => [x.id, x.tainted]),
      [[e.id, true]],
    );

    assert.equal(m.forgetEpisode(e.id, 'owner'), true);
    assert.deepEqual(m.recallEpisodes('fixture drone crashed'), [], 'context.intake no longer recalls it');
    assert.deepEqual(m.recallableEpisodes(), []);
    assert.equal(m.episodes().length, 1, 'it stays stored: the consolidation cursor never moves back');
    assert.equal(m.forgetEpisode(e.id, 'owner'), false, 'forgetting twice changes nothing');
    assert.equal(m.forgetEpisode('missing', 'owner'), false);

    assert.equal(m.restoreEpisode(e.id, 'owner'), true, 'undo');
    assert.equal(m.recallEpisodes('fixture drone crashed').length, 1);
    assert.equal(m.restoreEpisode(e.id, 'owner'), false);

    assert.deepEqual(
      m.historyOf(e.id).map((h) => [h.kind, h.source]),
      [
        ['episode-forgotten', 'owner'],
        ['episode-restored', 'owner'],
      ],
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('B-443-T02: the chat tool memory.forget_episode is a write that always goes to the owner, never a read', () => {
  const tool = builtinTools.find((t) => t.name === 'memory.forget_episode');
  assert.ok(tool, 'registered');
  assert.equal(tool.owner, true);
  assert.equal(tool.effect, 'write-local');
  assert.equal(tool.inverse, 'memory.restore_episode');
});
