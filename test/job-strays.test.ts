// F-239-T11: a job that changed a file its step does not name is looked at before its pull request. Invented data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADD_ONLY_FILES, strayFiles, strayHeldBy } from '../src/job-rules.ts';
import { prBody } from '../src/job-pr.ts';

const named = ['src/a.ts', 'web/lamp/**', 'docs/work/tasks/F-001-T01.json'];

test('F-239-T11: the files a job changed beyond those its step names, add-only files left out', () => {
  const changed = ['src/a.ts', 'web/lamp/on.ts', 'src/b.ts', 'docs/work/records/F-001.md', 'docs/BACKLOG.md'];
  assert.deepEqual(strayFiles(changed, named, ADD_ONLY_FILES), ['src/b.ts']);
  assert.deepEqual(
    strayFiles(['src/b.ts'], ['AGENTS.md', 'generated:x'], ADD_ONLY_FILES),
    [],
    'no files named: no guess',
  );
});

test('F-239-T11: a stray file that another running job names holds the PR; the rest do not', () => {
  const others = [
    { on: 'alpha:F-002-T01', resources: ['src/c.ts'] },
    { on: 'alpha:F-003-T01', resources: ['src/b.ts'] },
  ];
  assert.deepEqual(strayHeldBy(['src/b.ts', 'src/d.ts'], others), { on: 'alpha:F-003-T01', file: 'src/b.ts' });
  assert.equal(strayHeldBy(['src/d.ts'], others), null);
});

test('F-239-T11: the PR says the stray files in one line', () => {
  const facts = { report: 'Changed a. Tests pass. Nothing left.', stat: '', actedBy: 'x', misfits: [], max: 20_000 };
  assert.match(
    prBody({ ...facts, strays: ['src/b.ts', 'src/d.ts'] }),
    /^Files changed that the step does not name: src\/b\.ts, src\/d\.ts\.$/m,
  );
  assert.doesNotMatch(prBody({ ...facts, strays: [] }), /does not name/);
});
