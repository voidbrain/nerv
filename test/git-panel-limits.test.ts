// F-174-T16: what the Git window leaves alone, whatever a project's folder or its settings say. Temporary repositories
// with a bare one as their origin.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  gitBranch,
  gitCommit,
  gitFetch,
  gitPull,
  GitRefused,
  gitStatus,
  gitSwitch,
  type GitFolder,
} from '../src/git-panel.ts';
import { gitProject, run } from './fixtures/git-project.ts';

const posix = { skip: process.platform === 'win32' && 'a stand-in is a shell script' };

function project(t: TestContext) {
  const p = gitProject();
  t.after(() => p.remove());
  const log = join(p.root, 'ran');
  const tool = join(p.root, 'tool');
  writeFileSync(tool, `#!/bin/sh\necho "$*" >> '${log}'\ncat\n`);
  chmodSync(tool, 0o755);
  return {
    ...p,
    tool,
    folder: (id = 'relay/lane'): GitFolder => p.folders().find((f) => f.id === id)!,
    ran: () => (existsSync(log) ? readFileSync(log, 'utf8') : ''),
    own: (key: string, value: string) => run(p.primary, 'config', '--add', key, value),
    /** The owner's own settings, not the project's. */
    owners: (key: string, value: string) =>
      run(p.root, 'config', '--file', join(p.home, '.gitconfig'), '--add', key, value),
  };
}
const refused = (code: string) => (e: unknown) => {
  assert.ok(e instanceof GitRefused, String(e));
  assert.equal(e.code, code, `${e.code}: ${e.message} ${e.detail ?? ''}`);
  return true;
};
const commitFirst = async (folder: GitFolder) => {
  const s = await gitStatus(folder);
  return gitCommit(folder, { list: s.list, files: [0], message: 'x' });
};

/** A repository `part` in `at`, in its index as a submodule, whose own settings have a filter. */
function nested(p: ReturnType<typeof project>, at: string) {
  const part = join(at, 'part');
  mkdirSync(part);
  run(part, 'init', '-q');
  p.put(join(part, 'x'), 'x');
  run(part, 'add', '-A');
  run(part, 'commit', '-qm', 'part');
  run(at, 'update-index', '--add', '--cacheinfo', `160000,${run(part, 'rev-parse', 'HEAD')},part`);
  run(part, 'config', 'filter.odd.clean', p.tool);
  p.put(join(part, '.gitattributes'), '* filter=odd\n');
  p.put(join(part, 'x'), 'y');
  p.put(join(at, '.gitmodules'), '[submodule "part"]\n\tpath = part\n\turl = ./part\n\tignore = none\n');
}

test('git never works in a repository inside the worktree', posix, async (t) => {
  const p = project(t);
  const job = p.worktree('job-1a2b', '--detach');
  nested(p, job);
  await gitStatus(p.folder('relay/job-1a2b'));
  assert.equal(p.ran(), '', 'looking at a job');
  nested(p, p.lane);
  run(p.primary, 'branch', 'free');
  p.elsewhere('work', 'c.txt', 'x\n');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const s = await gitStatus(p.folder());
  assert.ok(s.files.some((f) => f.name === 'a.txt'));
  const files = [s.files.findIndex((f) => f.name === 'a.txt')];
  await assert.rejects(gitCommit(p.folder(), { list: s.list, files, message: 'x' }), refused('submodules'));
  await assert.rejects(gitBranch(p.folder(), 'next'), refused('submodules'));
  await assert.rejects(gitSwitch(p.folder(), 'free'), refused('submodules'));
  await assert.rejects(gitPull(p.folder()), refused('submodules'));
  await gitFetch(p.folder());
  assert.equal(p.ran(), '');
});

test('a branch that would bring such a repository into a worktree is not taken', posix, async (t) => {
  const p = project(t);
  const other = p.worktree('other', '-b', 'with-part');
  nested(p, other);
  run(other, 'add', '.gitmodules');
  run(other, 'commit', '-qm', 'part');
  run(p.primary, 'push', '-q', 'origin', 'with-part:work');
  run(p.primary, 'worktree', 'remove', '--force', other);
  await assert.rejects(gitSwitch(p.folder(), 'with-part'), refused('submodules'));
  await assert.rejects(gitPull(p.folder()), refused('submodules'));
  // In a new folder it is only an empty one.
  await gitFetch(p.folder());
  assert.equal(p.ran(), '');
});
