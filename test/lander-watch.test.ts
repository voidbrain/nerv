// B-653: a landing starts on a whole read of the verdict, and one reader of its own watches the verdicts while it runs.
// The lander is a program that waits; no GitHub. Neutral invented data.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Lander } from '../src/lander.ts';

const HEAD = 'a'.repeat(40);

test(
  'B-653: each start reads the verdict whole; each run watches with a new reader, which can stop it',
  { timeout: 20_000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-lander-watch-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const tool = join(dir, 'tool.mjs');
    writeFileSync(tool, 'setInterval(() => {}, 1000);');
    const seen = { whole: 0, readers: 0, watched: 0 };
    const lander = new Lander({
      db: new DatabaseSync(':memory:'),
      checkout: () => dir,
      notify: () => {},
      readPr: () => ({ state: 'OPEN', headRefOid: HEAD, statusCheckRollup: [] }),
      readVerdict: async () => {
        seen.whole++;
        return { verdict: 'APPROVE', head: HEAD, why: null };
      },
      watchVerdict: () => {
        seen.readers++;
        return async () => {
          seen.watched++;
          return { verdict: 'CHANGES', head: HEAD, why: 'changes requested' };
        };
      },
      tool,
      verdictEveryMs: 20,
    });
    for (const run of [1, 2]) {
      lander.request({ repo: 'alpha', pr: run, head: HEAD }, 'one', 'owner');
      await lander.settled('alpha');
      assert.equal(lander.rows().at(-1)!.reason, 'changes requested');
      assert.equal(seen.whole, run, 'the start of each run');
      assert.equal(seen.readers, run, 'nothing is kept from the run before');
    }
    assert.ok(seen.watched >= 2);
  },
);
