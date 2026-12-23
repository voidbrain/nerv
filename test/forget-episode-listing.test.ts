import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.ts';
import { formatEpisodes } from '../src/memory.ts';
import { builtinToolDescriptors, toolDocs } from '../src/executors.ts';

const episode = (summary: string, until: string) => ({
  since: '2030-01-01T00:00:00Z',
  until,
  summary,
  exchanges: 1,
  proposed: 0,
});

test('the episode list shows forgotten episodes apart, with the ids restore takes, so forgetting can be undone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-forget-episode-list-'));
  const store = new Store(join(dir, 'nerv.sqlite'));
  try {
    const m = store.memory;
    const kept = m.saveEpisode(episode('The fixture battery swelled.', '2030-01-02T00:00:00Z'));
    const gone = m.saveEpisode(episode('The fixture gate was moved.', '2030-01-03T00:00:00Z'));
    const list = () =>
      formatEpisodes(
        m.recallableEpisodes(),
        m.episodes(100).filter((e) => e.forgotten),
      );
    assert.equal(list().includes('Forgotten'), false);

    m.forgetEpisode(gone.id, 'owner');
    const [recallable, forgotten] = list().split('\n\nForgotten (undo with memory restore-episode ID):\n');
    assert.match(recallable!, new RegExp(`^${kept.id.slice(0, 8)} .*battery`));
    assert.match(forgotten!, new RegExp(`^${gone.id.slice(0, 8)} .*gate`));

    m.forgetEpisode(kept.id, 'owner');
    assert.match(list(), /^No recallable episodes\.\n\nForgotten/);
    assert.equal(formatEpisodes([], []), 'No episodes yet.');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the episode tools keep their owner card's descriptor but stay out of Misato's tool docs until there is room", () => {
  for (const name of ['memory.forget_episode', 'memory.restore_episode']) {
    assert.ok(builtinToolDescriptors.some((d) => d.name === name && d.description));
    assert.equal(
      toolDocs.some((d) => d.name === name),
      false,
    );
  }
});
