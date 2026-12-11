// B-322: every archived record keeps exactly one summary row. docs/archive/*.md merge with merge=union, and two branches
// that append at the same end can interleave their blocks (512f8518b and 99e2bc5a6, merged in 955db4cca): B-096 lost its
// summary row, and the Coordinator's live index then refused NERV's whole archive ("unsupported multiple/missing summary
// rows").
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const signals = ['🔴', '🟠', '🟡', '🟢', '🟣', '🔵'];
const heading = /^### (?:<a id="[fb]-\d+"><\/a>)?(?:\[(?:✨|🐞) )?([BF]-\d+)(?:\]\(#top\))?$/;

describe('B-322 archived record blocks', () => {
  const dir = 'docs/archive';
  for (const file of readdirSync(dir).filter((f) => /^backlog-\d{4}\.md$/.test(f))) {
    it(`${file}: each record has one summary row`, () => {
      const bad: string[] = [];
      let id: string | null = null;
      let rows = 0;
      const close = () => {
        if (id && rows !== 1) bad.push(`${id} (${rows})`);
      };
      for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
        if (line.startsWith('### ')) {
          close();
          id = heading.exec(line)?.[1] ?? null;
          rows = 0;
        } else if (id && line.startsWith('|') && signals.includes(line.split('|')[1]?.trim() ?? '')) rows++;
      }
      close();
      assert.deepEqual(bad, []);
    });
  }
});
