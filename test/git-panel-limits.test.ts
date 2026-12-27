// F-174-T16: what the Git window leaves alone, whatever a project's folder or its settings say. Temporary repositories
// with a bare one as their origin.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  gitBranch,
  gitCommit,
  gitFetch,
  gitPull,
  gitPush,
  GitRefused,
  gitStatus,
  gitSwitch,
  gitWorktree,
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

test("a project whose own settings hold more than plain ones is refused, with the setting's name", posix, async (t) => {
  const p = project(t);
  const more = join(p.root, 'more');
  writeFileSync(more, `[filter "odd"]\n\tclean = ${p.tool}\n[core]\n\tsshCommand = ${p.tool}\n`);
  p.put(join(p.lane, '.gitattributes'), '*.txt filter=odd\n');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const head = run(p.lane, 'rev-parse', 'HEAD');
  for (const [key, name, value] of [
    ['include.path', 'include.path', more],
    ['includeIf.onbranch:work.path', 'includeif.….path', more],
    ['includeIf.onbranch:next.path', 'includeif.….path', more],
    ['includeIf.gitdir:**/worktrees/lane.path', 'includeif.….path', more],
    ['core.sshCommand', 'core.sshcommand', p.tool],
    ['core.fsmonitor', 'core.fsmonitor', p.tool],
    ['core.worktree', 'core.worktree', p.root],
    ['credential.https://word:invented@host.invalid.helper', 'credential.….helper', p.tool],
    ['remote.origin.vcs', 'remote.….vcs', 'odd'],
    ['remote.origin.uploadpack', 'remote.….uploadpack', p.tool],
    ['remote.origin.receivepack', 'remote.….receivepack', p.tool],
    ['url.odd://.pushInsteadOf', 'url.….pushinsteadof', p.root],
    ['branch.work.mergeOptions', 'branch.….mergeoptions', '--squash'],
    ['filter.odd.clean', 'filter.….clean', p.tool],
    ['hook.odd.command', 'hook.….command', p.tool],
    ['submodule.part.update', 'submodule.….update', `!${p.tool}`],
    ['gpg.program', 'gpg.program', p.tool],
    ['alias.remote-odd', 'alias.remote-odd', `!${p.tool}`],
    ['protocol.ext.allow', 'protocol.….allow', 'always'],
  ] as const) {
    p.own(key, value);
    for (const attempt of [
      () => gitStatus(p.folder()),
      () => gitFetch(p.folder()),
      () => gitPull(p.folder()),
      () => gitPush(p.folder(), head),
      () => commitFirst(p.folder()),
      () => gitBranch(p.folder(), 'next'),
      () => gitWorktree(p.folder('relay'), 'next'),
    ])
      await assert.rejects(attempt(), (e: unknown) => refused('settings')(e) && (e as GitRefused).detail === name, key);
    run(p.primary, 'config', '--unset-all', key);
  }
  assert.equal(p.ran(), '');
  assert.equal((await gitStatus(p.folder())).branch, 'work');
});

test('the settings that projects usually have are fine', async (t) => {
  const p = project(t);
  for (const [key, value] of [
    ['user.name', 'Test'],
    ['user.email', 'test@example.invalid'],
    ['pull.rebase', 'true'],
    ['pull.ff', 'only'],
    ['push.default', 'simple'],
    ['fetch.prune', 'true'],
    ['core.autocrlf', 'false'],
    ['core.symlinks', 'true'],
    ['merge.conflictStyle', 'diff3'],
    ['remote.other.url', p.origin],
    ['remote.other.fetch', '+refs/heads/*:refs/remotes/other/*'],
    ['branch.work.remote', 'origin'],
    ['branch.work.merge', 'refs/heads/work'],
    ['branch.work.description', 'invented'],
    ['branch.work.vscode-merge-base', 'origin/main'],
    ['submodule.active', '.'],
    ['submodule.part.url', p.origin],
    ['submodule.part.active', 'true'],
    ['lfs.repositoryformatversion', '0'],
  ] as const)
    p.own(key, value);
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const s = await commitFirst(p.folder());
  assert.deepEqual((await gitPush(p.folder(), s.head!)).remote, { ahead: 0, behind: 0 });
});

test("the owner's own settings that hold for one worktree or branch start no filter and no hook", posix, async (t) => {
  const p = project(t);
  const more = join(p.root, 'more');
  writeFileSync(
    more,
    `[filter "odd"]\n\tclean = ${p.tool}\n[hook "odd"]\n\tevent = post-commit\n\tcommand = ${p.tool}\n`,
  );
  p.owners('includeIf.gitdir:**/worktrees/lane.path', more);
  p.put(join(p.lane, '.gitattributes'), 'b.txt filter=odd\n');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  p.put(join(p.lane, 'b.txt'), 'two\n');
  const { files } = await gitStatus(p.folder());
  assert.deepEqual(files[1], { name: 'b.txt', change: 'changed', kept: 'filter' });
  await commitFirst(p.folder());
  assert.equal(p.ran(), '');
});

test('only an address of a known kind is asked, as git reads it in the end', posix, async (t) => {
  const p = project(t);
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const { head } = await commitFirst(p.folder());
  p.owners('alias.remote-odd', `!${p.tool}`);
  p.owners('alias.remote-HTTPS', `!${p.tool}`);
  for (const url of [
    'odd://host.invalid/x',
    'odd::host.invalid/x',
    `ext::${p.tool}`,
    'HTTPS://host.invalid/x',
    '-x',
    '--x:y',
  ]) {
    run(p.primary, 'config', 'remote.origin.url', url);
    for (const attempt of [
      () => gitFetch(p.folder()),
      () => gitPull(p.folder()),
      () => gitWorktree(p.folder('relay'), 'next'),
      () => gitPush(p.folder(), head!),
    ])
      await assert.rejects(attempt(), refused('address'), url);
  }
  run(p.primary, 'config', 'remote.origin.url', p.origin);
  p.owners('url.odd://.pushInsteadOf', p.root);
  await assert.rejects(gitPush(p.folder(), head!), refused('address'));
  await gitFetch(p.folder());
  p.owners('url.odd://.insteadOf', p.root);
  await assert.rejects(gitFetch(p.folder()), refused('address'));
  assert.equal(p.ran(), '');
});

test('git itself is told the known kinds of address too', posix, async (t) => {
  const p = project(t);
  p.owners('alias.remote-odd', `!${p.tool}`);
  p.owners('remote.origin.vcs', 'odd');
  await assert.rejects(gitFetch(p.folder()), GitRefused);
  assert.equal(p.ran(), '');
});

test('a pull is a plain step forward, whatever the settings add to a merge', posix, async (t) => {
  const p = project(t);
  run(p.lane, 'push', '-q', 'origin', 'work');
  p.elsewhere('work', 'c.txt', 'x\n');
  p.owners('merge.verifySignatures', 'true');
  p.owners('gpg.program', p.tool);
  p.owners('branch.work.mergeOptions', '--squash --autostash --verify-signatures');
  const s = await gitPull(p.folder());
  assert.equal(p.ran(), '');
  assert.equal(s.head, run(p.origin, 'rev-parse', 'work'));
  assert.equal(s.total, 0);
});

test("no link anywhere in what git writes, and no origin's branch that stands for one here", posix, async (t) => {
  const p = project(t);
  const outside = join(p.root, 'outside');
  mkdirSync(outside);
  p.elsewhere('feature/x', 'c.txt', 'x\n');
  const common = join(p.primary, '.git');
  mkdirSync(join(common, 'refs/remotes/origin'), { recursive: true });
  for (const path of [
    'refs/remotes/origin/feature',
    'logs/refs/remotes/origin/feature',
    'objects/zz',
    'refs/heads/next',
  ]) {
    mkdirSync(join(common, path, '..'), { recursive: true });
    symlinkSync(outside, join(common, path));
    await assert.rejects(gitFetch(p.folder()), refused('failed'), path);
    await assert.rejects(gitWorktree(p.folder('relay'), 'next/x'), refused('failed'), path);
    unlinkSync(join(common, path));
  }
  const main = run(p.primary, 'rev-parse', 'main');
  p.elsewhere('moves', 'd.txt', 'x\n');
  writeFileSync(join(common, 'refs/remotes/origin/moves'), 'ref: refs/heads/main\n');
  await assert.rejects(gitFetch(p.folder()), refused('failed'));
  unlinkSync(join(common, 'refs/remotes/origin/moves'));
  assert.equal(run(p.primary, 'rev-parse', 'main'), main);
  assert.deepEqual(readdirSync(outside), []);
  renameSync(join(common, 'worktrees'), join(outside, 'worktrees'));
  symlinkSync(join(outside, 'worktrees'), join(common, 'worktrees'));
  await assert.rejects(gitWorktree(p.folder('relay'), 'next'), refused('failed'));
  assert.deepEqual(readdirSync(join(outside, 'worktrees')), ['lane']);
});

test("git's words show no more of an address than its host", async (t) => {
  const p = project(t);
  for (const url of [
    'http://127.0.0.1:1/x.git?word=invented-word',
    'http://127.0.0.1:1/x.git#invented-word',
    'http://invented-word@127.0.0.1:1/x.git',
    'http://one:invented-word@127.0.0.1:1/invented-word/x.git',
    'nowhere/x.git?word=invented-word',
  ]) {
    run(p.primary, 'remote', 'set-url', 'origin', url);
    await assert.rejects(gitFetch(p.folder()), (e: unknown) => {
      refused('offline')(e);
      assert.doesNotMatch((e as GitRefused).detail ?? '', /invented-word/, url);
      return true;
    });
  }
});

test('a branch that only stands for another one is not offered and not switched to', async (t) => {
  const p = project(t);
  run(p.primary, 'branch', 'free');
  run(p.primary, 'symbolic-ref', 'refs/heads/other-name', 'refs/heads/main');
  assert.deepEqual((await gitStatus(p.folder())).branches, ['free']);
  await assert.rejects(gitSwitch(p.folder(), 'other-name'), refused('gone'));
  // And main may stand for another: that one is main then.
  run(p.primary, 'symbolic-ref', '-d', 'refs/heads/other-name');
  run(p.primary, 'branch', '-m', 'main', 'real');
  run(p.primary, 'symbolic-ref', 'refs/heads/main', 'refs/heads/real');
  assert.deepEqual((await gitStatus(p.folder())).branches, ['free']);
});

test("a project's own folder of hooks is one in its checkout, never in a worktree", posix, async (t) => {
  const p = project(t);
  const inside = join(p.primary, 'nested-tree');
  run(p.primary, 'worktree', 'add', '-q', '--detach', inside, 'main');
  symlinkSync(p.lane, join(p.primary, 'to-lane'));
  for (const path of [p.lane, join(p.lane, 'hooks'), '../relay.worktrees/lane', inside, 'to-lane/hooks', p.root, '~']) {
    run(p.primary, 'config', 'core.hooksPath', path);
    await assert.rejects(
      gitStatus(p.folder()),
      (e: unknown) => refused('settings')(e) && (e as GitRefused).detail === 'core.hookspath',
      path,
    );
  }
  for (const path of ['.husky/_', join(p.primary, 'hooks'), '.git/hooks']) {
    run(p.primary, 'config', 'core.hooksPath', path);
    await gitStatus(p.folder());
  }
});

test("a project does not take git's care of names off", async (t) => {
  const p = project(t);
  for (const key of ['core.protectHFS', 'core.protectNTFS']) {
    p.own(key, 'false');
    await assert.rejects(gitStatus(p.folder()), refused('settings'), key);
    run(p.primary, 'config', '--unset-all', key);
  }
});

test('a branch of the origin that is no plain file holds nothing up', posix, async (t) => {
  const p = project(t);
  const pipe = join(p.primary, '.git/refs/remotes/origin/odd');
  mkdirSync(join(pipe, '..'), { recursive: true });
  execFileSync('mkfifo', [pipe]);
  // Lets go of whoever waits at it, so that a failure here is one and no test run without an end.
  const release = setTimeout(() => {
    closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
    unlinkSync(pipe);
  }, 5000);
  await assert.rejects(gitFetch(p.folder()), refused('failed'));
  clearTimeout(release);
  unlinkSync(pipe);
  await gitFetch(p.folder());
});

test('an origin that is a folder in a worktree is not asked', posix, async (t) => {
  const p = project(t);
  const local = join(p.lane, 'own.git');
  run(p.root, 'clone', '-q', '--bare', p.origin, local);
  symlinkSync(local, join(p.root, 'linked.git'));
  for (const url of [local, `file://${local}`, '../relay.worktrees/lane/own.git', join(p.root, 'linked.git')]) {
    run(p.primary, 'config', 'remote.origin.url', url);
    await assert.rejects(gitFetch(p.folder()), refused('address'), url);
    await assert.rejects(gitPush(p.folder(), run(p.lane, 'rev-parse', 'HEAD')), GitRefused, url);
  }
  // Git also looks at a few other names for an address, which may be such a folder.
  const far = join(p.root, 'far');
  symlinkSync(local, `${far}.git`);
  const near = join(p.root, 'near');
  mkdirSync(near);
  symlinkSync(local, join(near, '.git'));
  const own = join(p.home, 'own');
  symlinkSync(local, own);
  for (const url of [far, `file://${far}`, near, '~/own']) {
    run(p.primary, 'config', 'remote.origin.url', url);
    await assert.rejects(gitFetch(p.folder()), refused('address'), url);
  }
  symlinkSync(p.origin, join(p.root, 'usual.git'));
  for (const url of [`file://${p.origin}`, join(p.root, 'usual')]) {
    run(p.primary, 'config', 'remote.origin.url', url);
    await gitFetch(p.folder());
  }
});
