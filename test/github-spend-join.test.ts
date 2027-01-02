// F-280-T01 the join: the real default gh runners of the service's parts → the one file → the report names each asker.
// A `gh` of this test's own is first on PATH; no GitHub is asked.
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { it } from 'node:test';
import { GithubSpend } from '../src/github-spend.ts';
import { ghPr } from '../src/lander.ts';
import { branchPrs, countOpenPrsLater } from '../src/open-prs.ts';
import { greenPrs } from '../src/stall-watch.ts';
import { readTaken } from '../src/step-taken.ts';

it('each real caller is counted under its own name', { skip: process.platform === 'win32' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spend-join-'));
  const before = { path: process.env['PATH'], home: process.env['NERV_HOME'] };
  try {
    writeFileSync(join(dir, 'gh'), "#!/bin/sh\necho '[]'\n");
    chmodSync(join(dir, 'gh'), 0o700);
    process.env['PATH'] = `${dir}${delimiter}${before.path}`;
    process.env['NERV_HOME'] = dir;
    await Promise.allSettled([
      ghPr('alpha', 1),
      branchPrs('alpha', 'coding/x'),
      countOpenPrsLater('alpha'),
      greenPrs('alpha'),
      readTaken('alpha'),
    ]);
    const names = new GithubSpend(join(dir, 'github-spend.jsonl')).report().spenders.map((s) => s.who);
    assert.deepEqual(names.sort(), ['PR branches', 'lander', 'open PR count', 'stall watch', 'taken steps']);
  } finally {
    process.env['PATH'] = before.path;
    if (before.home === undefined) delete process.env['NERV_HOME'];
    else process.env['NERV_HOME'] = before.home;
    rmSync(dir, { recursive: true, force: true });
  }
});
