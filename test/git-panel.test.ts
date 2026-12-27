// F-174-T16: git for the Coding page's Git window, on temporary repositories with a bare one as their origin.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  gitBranch,
  gitCommit,
  gitFetch,
  gitFolders,
  GitRefused,
  gitPull,
  gitPush,
  gitStatus,
  gitSwitch,
  gitWorktree,
  type GitFolder,
} from '../src/git-panel.ts';
import type { GitStatus } from '../src/git-view.ts';
import { gitProject, run } from './fixtures/git-project.ts';

const posix = { skip: process.platform === 'win32' && 'a stand-in is a shell script' };

function project(t: TestContext) {
  const p = gitProject();
  t.after(() => p.remove());
  const folder = (id = 'relay/lane'): GitFolder => p.folders().find((f) => f.id === id)!;
  const heads = () => run(p.origin, 'for-each-ref', '--format=%(refname) %(objectname)');
  return { ...p, folder, heads };
}
const refused = (code: string) => (e: unknown) => {
  assert.ok(e instanceof GitRefused, String(e));
  assert.equal(e.code, code, `${e.code}: ${e.message} ${e.detail ?? ''}`);
  return true;
};
const pick = (s: GitStatus, ...names: string[]) => names.map((name) => s.files.findIndex((f) => f.name === name));
const commit = (folder: GitFolder, s: GitStatus, message: string, ...names: string[]) =>
  gitCommit(folder, { list: s.list, files: pick(s, ...names), message });

test('the places are the worktrees and the checkouts of the projects, never the install', (t) => {
  const p = project(t);
  p.worktree('job-1a2b', '--detach');
  assert.deepEqual(
    p.folders().map((f) => [f.id, f.kind]),
    [
      ['relay/job-1a2b', 'job'],
      ['relay/lane', 'worktree'],
      ['relay', 'primary'],
    ],
  );
  const repos = [{ id: 'relay', localPath: p.primary, defaultBranch: 'main' }];
  assert.deepEqual(gitFolders({ home: p.home, repos, installs: [p.primary] }), []);
});

test('the state: changed files, commits not pushed and not pulled, the branches that are free', async (t) => {
  const p = project(t);
  run(p.primary, 'branch', 'free');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  p.put(join(p.lane, 'new folder/n w.txt'), 'x\n');
  p.put(join(p.lane, '.env.local'), 'x\n');
  rmSync(join(p.lane, 'b.txt'));
  const s = await gitStatus(p.folder());
  assert.deepEqual(s.files, [
    { name: 'a.txt', change: 'changed' },
    { name: 'b.txt', change: 'deleted' },
    { name: '.env.local', change: 'new', keys: true },
    { name: 'new folder/n w.txt', change: 'new' },
  ]);
  assert.deepEqual(
    [s.branch, s.main, s.total, s.remote, s.beyondMain, s.branches],
    ['work', 'main', 4, null, 0, ['free']],
  );
  assert.equal(s.head, run(p.lane, 'rev-parse', 'HEAD'));
});

test('a commit takes the chosen files and nothing else, whatever they are called', async (t) => {
  const p = project(t);
  const odd = process.platform === 'win32' ? ['-n.txt', 'é è.txt'] : ['-n.txt', ':(glob)**', '*.txt', 'é è.txt'];
  for (const name of odd) p.put(join(p.lane, name), 'x\n');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  p.put(join(p.lane, 'left.txt'), 'x\n');
  p.put(join(p.lane, 'staged.txt'), 'x\n');
  rmSync(join(p.lane, 'b.txt'));
  run(p.lane, 'add', 'staged.txt');
  const before = await gitStatus(p.folder());
  const s = await commit(p.folder(), before, '--amend $(touch no)\n\n# kept', 'b.txt', ...odd);
  assert.deepEqual(
    run(p.lane, 'show', '--name-status', '--format=', '-z', 'HEAD').split('\0').filter(Boolean).sort(),
    ['D', 'b.txt', ...odd.flatMap((name) => ['A', name])].sort(),
  );
  assert.equal(run(p.lane, 'log', '-1', '--format=%B'), '--amend $(touch no)\n\n# kept');
  assert.equal(run(p.lane, 'log', '-1', '--format=%an <%ae>'), 'Test <test@example.invalid>');
  assert.equal(run(p.lane, 'rev-parse', 'HEAD~1'), before.head);
  assert.deepEqual(
    s.files.map((f) => f.name),
    ['a.txt', 'staged.txt', 'left.txt'],
  );
  assert.equal(s.beyondMain, 1);
  assert.equal(run(p.primary, 'status', '--porcelain'), '', 'the checkout is as it was');
});

test('a list that is no longer true commits nothing', async (t) => {
  const p = project(t);
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const s = await gitStatus(p.folder());
  p.put(join(p.lane, 'c.txt'), 'x\n');
  await assert.rejects(commit(p.folder(), s, 'x', 'a.txt'), refused('stale'));
  const now = await gitStatus(p.folder());
  for (const files of [[], [7], [-1], [0.5]])
    await assert.rejects(gitCommit(p.folder(), { list: now.list, files, message: 'x' }), refused('asked'));
  for (const message of ['', ' \n', 'x'.repeat(5001)])
    await assert.rejects(gitCommit(p.folder(), { list: now.list, files: [0], message }), refused('message'));
  assert.equal(run(p.lane, 'rev-parse', 'HEAD'), s.head);
});

test('a push sends the branch as it was seen, and never one the origin has moved past', async (t) => {
  const p = project(t);
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const first = await commit(p.folder(), await gitStatus(p.folder()), 'second', 'a.txt');
  await assert.rejects(gitPush(p.folder(), run(p.primary, 'rev-parse', 'main')), refused('stale'));
  const pushed = await gitPush(p.folder(), first.head!);
  assert.deepEqual(pushed.remote, { ahead: 0, behind: 0 });
  assert.equal(run(p.origin, 'rev-parse', 'work'), first.head);
  await assert.rejects(gitPush(p.folder(), first.head!), refused('nothing'));

  p.elsewhere('work', 'c.txt', 'x\n');
  p.put(join(p.lane, 'a.txt'), 'three\n');
  const mine = await commit(p.folder(), await gitStatus(p.folder()), 'third', 'a.txt');
  const before = p.heads();
  // The page does not know yet; the origin does.
  await assert.rejects(gitPush(p.folder(), mine.head!), refused('rejected'));
  assert.deepEqual((await gitFetch(p.folder())).remote, { ahead: 1, behind: 1 });
  await assert.rejects(gitPush(p.folder(), mine.head!), refused('diverged'));
  await assert.rejects(gitPull(p.folder()), refused('diverged'));
  assert.equal(p.heads(), before);
  assert.equal(run(p.lane, 'rev-parse', 'HEAD'), mine.head);
});

test('a pull only moves forward, and leaves what is not committed', async (t) => {
  const p = project(t);
  await assert.rejects(gitPull(p.folder()), refused('no-remote'));
  p.elsewhere('work', 'c.txt', 'x\n');
  p.put(join(p.lane, 'a.txt'), 'mine\n');
  const s = await gitPull(p.folder());
  assert.deepEqual(s.remote, { ahead: 0, behind: 0 });
  assert.equal(readFileSync(join(p.lane, 'c.txt'), 'utf8'), 'x\n');
  assert.equal(readFileSync(join(p.lane, 'a.txt'), 'utf8'), 'mine\n');
  p.elsewhere('work', 'a.txt', 'theirs\n');
  await assert.rejects(gitPull(p.folder()), refused('overwrites'));
  assert.equal(readFileSync(join(p.lane, 'a.txt'), 'utf8'), 'mine\n');
  assert.equal(run(p.lane, 'rev-parse', 'HEAD'), s.head);
});

test('a new branch keeps the changes, a switch goes only to a branch that is free', async (t) => {
  const p = project(t);
  p.put(join(p.lane, 'a.txt'), 'mine\n');
  const s = await gitBranch(p.folder(), 'fix/one');
  assert.deepEqual([s.branch, s.files.length, s.branches], ['fix/one', 1, ['work']]);
  assert.doesNotMatch(run(p.primary, 'config', '--local', '--list'), /^branch\./m);
  for (const branch of ['main', 'nope', '-f', '--orphan', 'refs/heads/work', 'work~1', 'fix/one'])
    await assert.rejects(gitSwitch(p.folder(), branch), refused('gone'), branch);
  assert.equal((await gitSwitch(p.folder(), 'work')).branch, 'work');
  run(p.primary, 'branch', 'other', 'main');
  p.worktree('second', '-b', 'taken');
  p.worktree('job-1a2b', '--detach');
  run(p.primary, 'branch', 'coding/1a2b');
  assert.deepEqual((await gitStatus(p.folder())).branches.sort(), ['fix/one', 'other']);
});

test('a name for a branch is plain, free, and not main', async (t) => {
  const p = project(t);
  const bad = [
    '',
    '-f',
    '.x',
    'a..b',
    'a b',
    'a/',
    '/a',
    'a//b',
    'x.lock',
    'a@{1}',
    'a~1',
    'HEAD',
    'head',
    'x\ny',
    'é',
  ];
  const kept = ['main', 'MAIN', 'coding/x', 'Coding/x', 'x'.repeat(101)];
  for (const name of [...bad, ...kept]) {
    await assert.rejects(gitBranch(p.folder(), name), refused('name'), name);
    await assert.rejects(gitWorktree(p.folder(), name), refused('name'), name);
  }
  await assert.rejects(gitBranch(p.folder(), 'work'), refused('exists'));
  assert.deepEqual(run(p.primary, 'branch', '--format=%(refname:short)').split('\n').sort(), ['main', 'work']);
});

test("a new worktree starts at the origin's main branch as it is now", async (t) => {
  const p = project(t);
  p.elsewhere('main', 'c.txt', 'x\n');
  // Also from the project's own checkout, which stays where it is.
  const main = run(p.primary, 'rev-parse', 'main');
  assert.deepEqual(await gitWorktree(p.folder('relay'), 'fix/two'), { place: 'relay/fix-two' });
  const made = await gitStatus(p.folder('relay/fix-two'));
  assert.deepEqual([made.branch, made.head, made.total], ['fix/two', run(p.origin, 'rev-parse', 'main'), 0]);
  assert.equal(run(p.primary, 'rev-parse', 'main'), main);
  mkdirSync(join(p.root, 'relay.worktrees/three'));
  await assert.rejects(gitWorktree(p.folder(), 'three'), refused('exists'));
  await assert.rejects(gitWorktree(p.folder(), 'job-x'), refused('name'));
});

test("the project's checkout, a job's worktree, main, no branch and an unfinished merge are closed", async (t) => {
  const p = project(t);
  p.worktree('job-1a2b', '--detach');
  run(p.primary, 'checkout', '-q', '-b', 'aside');
  run(p.worktree('on-main', '--detach'), 'checkout', '-q', 'main');
  p.worktree('loose', '--detach');
  const at = (name: string) => join(p.root, 'relay.worktrees', name);
  for (const path of [p.primary, at('job-1a2b'), at('on-main'), at('loose')]) p.put(join(path, 'a.txt'), 'two\n');
  const before = [p.heads(), run(p.primary, 'for-each-ref')];
  const all = async (id: string, code: string, ...but: string[]) => {
    const f = p.folder(id);
    const s = await gitStatus(f);
    const tries: Record<string, () => Promise<unknown>> = {
      commit: () => commit(f, s, 'x', 'a.txt'),
      push: () => gitPush(f, s.head!),
      pull: () => gitPull(f),
      switch: () => gitSwitch(f, 'work'),
      branch: () => gitBranch(f, 'new'),
    };
    for (const [name, attempt] of Object.entries(tries))
      if (!but.includes(name)) await assert.rejects(attempt(), refused(code), `${id} ${name}`);
  };
  await all('relay', 'primary');
  await all('relay/job-1a2b', 'job');
  await all('relay/on-main', 'main', 'switch', 'branch');
  await all('relay/loose', 'no-branch', 'branch');
  p.elsewhere('theirs', 'a.txt', 'theirs\n');
  await gitFetch(p.folder());
  p.put(join(p.lane, 'a.txt'), 'mine\n');
  run(p.lane, 'commit', '-qam', 'mine');
  assert.throws(() => run(p.lane, 'merge', 'origin/theirs'));
  before[0] = p.heads();
  before[1] = run(p.primary, 'for-each-ref');
  await all('relay/lane', 'underway');
  assert.deepEqual([p.heads(), run(p.primary, 'for-each-ref')], before);
});

test('what the origin calls its main branch is one too', async (t) => {
  const p = project(t);
  p.elsewhere('trunk', 'c.txt', 'x\n');
  run(p.lane, 'checkout', '-q', '-b', 'trunk');
  run(p.primary, 'fetch', '-q');
  run(p.primary, 'remote', 'set-head', 'origin', 'trunk');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const s = await gitStatus(p.folder());
  assert.equal(s.onMain, true);
  await assert.rejects(commit(p.folder(), s, 'x', 'a.txt'), refused('main'));
});

test('one change at a time in a project', async (t) => {
  const p = project(t);
  const [one, two] = await Promise.allSettled([gitFetch(p.folder()), gitFetch(p.folder('relay'))]);
  assert.equal(one.status, 'fulfilled');
  assert.ok(two.status === 'rejected' && refused('busy')(two.reason));
  await gitFetch(p.folder());
});

test(
  "a push runs the checkout's push guard, which gets no secret of NERV; nothing else runs a hook",
  posix,
  async (t) => {
    const p = project(t);
    const ran = join(p.root, 'ran');
    const hook = (name: string, body: string) => {
      mkdirSync(join(p.primary, '.git/hooks'), { recursive: true });
      writeFileSync(join(p.primary, '.git/hooks', name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(p.primary, '.git/hooks', name), 0o755);
    };
    for (const name of ['pre-commit', 'commit-msg', 'prepare-commit-msg', 'post-commit', 'post-checkout', 'post-merge'])
      hook(name, `echo ${name} >> '${ran}'; exit 1`);
    hook('reference-transaction', `echo reference >> '${ran}'`);
    process.env.NERV_INVENTED_SECRET = 'invented';
    t.after(() => delete process.env.NERV_INVENTED_SECRET);
    p.put(join(p.lane, 'a.txt'), 'two\n');
    await commit(p.folder(), await gitStatus(p.folder()), 'second', 'a.txt');
    await gitBranch(p.folder(), 'next');
    const s = await gitSwitch(p.folder(), 'work');
    p.elsewhere('work', 'c.txt', 'x\n');
    await gitWorktree(p.folder(), 'three');
    assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, 'utf8') : '');
    run(p.origin, 'update-ref', '-d', 'refs/heads/work');
    run(p.primary, 'update-ref', '-d', 'refs/remotes/origin/work');
    rmSync(ran, { force: true });
    hook('pre-push', `env > '${ran}'; echo 'Refused: an invented rule' >&2; exit 1`);
    await assert.rejects(gitPush(p.folder(), s.head!), (e: unknown) => {
      refused('rejected')(e);
      assert.match((e as GitRefused).detail!, /Refused: an invented rule/);
      return true;
    });
    assert.doesNotMatch(readFileSync(ran, 'utf8'), /NERV_INVENTED_SECRET/);
    assert.doesNotMatch(p.heads(), /heads\/work/);
    rmSync(join(p.primary, '.git/hooks/pre-push'));
    await gitPush(p.folder(), s.head!);
    assert.equal(run(p.origin, 'rev-parse', 'work'), s.head);
  },
);

test('nothing that the settings of the project name is run', posix, async (t) => {
  const p = project(t);
  const ran = join(p.root, 'ran');
  const tool = join(p.root, 'tool');
  writeFileSync(tool, `#!/bin/sh\necho "$0 $*" >> '${ran}'\ncat\n`);
  chmodSync(tool, 0o755);
  const set = (key: string, value = tool) => run(p.primary, 'config', '--add', key, value);
  for (const key of ['core.fsmonitor', 'gpg.program', 'core.pager', 'core.editor', 'diff.external']) set(key);
  set('commit.gpgSign', 'true');
  set('push.gpgSign', 'true');
  set('filter.odd.clean');
  set('filter.odd.smudge');
  set('filter.odd.required', 'true');
  set('diff.odd.textconv');
  // Git 2.54 and newer: hooks in the settings, which no hooks folder switches off.
  set('hook.odd.name.command');
  for (const event of ['pre-commit', 'post-commit', 'post-checkout', 'post-merge', 'reference-transaction', 'pre-push'])
    set('hook.odd.name.event', event);
  p.put(join(p.lane, 'a.txt'), 'two\n');
  p.put(join(p.lane, 'k.odd'), 'x\n');
  p.put(join(p.lane, '.gitattributes'), '*.odd filter=odd diff=odd\n');
  const s = await gitStatus(p.folder());
  assert.equal(s.files.find((f) => f.name === 'k.odd')?.kept, 'filter');
  await assert.rejects(commit(p.folder(), s, 'x', 'k.odd'), refused('asked'));
  const made = await commit(p.folder(), s, 'second', 'a.txt', '.gitattributes');
  await gitBranch(p.folder(), 'next');
  await gitSwitch(p.folder(), 'work');
  assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, 'utf8') : '');

  // On the way to the origin the settings of the project would run one: refused before git starts.
  const before = p.heads();
  await assert.rejects(gitPush(p.folder(), made.head!), refused('program'));
  await assert.rejects(gitFetch(p.folder()), refused('program'));
  run(p.primary, 'config', '--remove-section', 'hook.odd.name');
  for (const key of [
    'core.sshCommand',
    'core.gitProxy',
    'core.askPass',
    'core.alternateRefsCommand',
    'credential.helper',
    'credential.https://host.invalid.helper',
    'remote.origin.uploadpack',
    'remote.origin.receivepack',
    'remote.origin.vcs',
  ]) {
    set(key);
    for (const attempt of [
      () => gitFetch(p.folder()),
      () => gitPull(p.folder()),
      () => gitWorktree(p.folder(), 'new'),
      () => gitPush(p.folder(), made.head!),
    ])
      await assert.rejects(attempt(), refused('program'), key);
    run(p.primary, 'config', '--unset-all', key);
  }
  // Also from a file that the settings take in.
  writeFileSync(join(p.root, 'more'), `[core]\n\tsshCommand = ${tool}\n`);
  set('include.path', join(p.root, 'more'));
  await assert.rejects(gitFetch(p.folder()), refused('program'));
  run(p.primary, 'config', '--unset-all', 'include.path');
  run(p.primary, 'remote', 'set-url', 'origin', `ext::${tool}`);
  await assert.rejects(gitFetch(p.folder()), refused('program'));
  await assert.rejects(gitPush(p.folder(), made.head!), refused('program'));
  assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, 'utf8') : '');
  assert.equal(p.heads(), before);
});

test('a checkout that a filter would change is left to a terminal', posix, async (t) => {
  const p = project(t);
  p.elsewhere('work', '.gitattributes', '*.odd filter=odd\n');
  p.elsewhere('work', 'k.odd', 'x\n');
  run(p.primary, 'config', 'filter.odd.smudge', 'cat');
  const head = run(p.lane, 'rev-parse', 'HEAD');
  await assert.rejects(gitPull(p.folder()), refused('filter'));
  run(p.primary, 'branch', 'odd', 'origin/work');
  await assert.rejects(gitSwitch(p.folder(), 'odd'), refused('filter'));
  assert.equal(run(p.lane, 'rev-parse', 'HEAD'), head);
});

test("a link or another folder in the place of git's own data stops every change", posix, async (t) => {
  const p = project(t);
  p.put(join(p.lane, 'a.txt'), 'two\n');
  const s = await gitStatus(p.folder());
  const admin = join(p.primary, '.git/worktrees/lane');
  const outside = join(p.root, 'outside');
  writeFileSync(outside, 'as it was\n');
  rmSync(join(admin, 'logs/HEAD'), { force: true });
  symlinkSync(outside, join(admin, 'logs/HEAD'));
  await assert.rejects(commit(p.folder(), s, 'x', 'a.txt'), refused('failed'));
  assert.equal(readFileSync(outside, 'utf8'), 'as it was\n');
  rmSync(join(admin, 'logs/HEAD'));
  const other = join(p.root, 'other-git');
  run(p.root, 'init', '-q', '--bare', other);
  writeFileSync(join(admin, 'commondir'), `${other}\n`);
  await assert.rejects(gitStatus(p.folder()), refused('failed'));
  writeFileSync(join(admin, 'commondir'), '../..\n');
  writeFileSync(join(p.primary, '.git/commondir'), `${other}\n`);
  await assert.rejects(gitStatus(p.folder()), refused('failed'));
  rmSync(join(p.primary, '.git/commondir'));
  // Its own `.git` file is not asked where its data is.
  const elsewhere = join(p.root, 'elsewhere');
  run(p.root, 'init', '-q', elsewhere);
  run(elsewhere, 'config', 'core.fsmonitor', join(p.root, 'never'));
  assert.equal((await commit(p.folder(), await gitStatus(p.folder()), 'second', 'a.txt')).beyondMain, 1);
});

test('without a name for git no commit is made, and the words say so', async (t) => {
  const p = project(t);
  writeFileSync(join(p.home, '.gitconfig'), '[user]\n\tuseConfigOnly = true\n[gc]\n\tauto = 0\n');
  p.put(join(p.lane, 'a.txt'), 'two\n');
  await assert.rejects(commit(p.folder(), await gitStatus(p.folder()), 'x', 'a.txt'), refused('identity'));
});

test('an origin that is not there, or none, is said; an address keeps its password', async (t) => {
  const p = project(t);
  run(p.primary, 'remote', 'set-url', 'origin', join(p.root, 'nowhere.git'));
  await assert.rejects(gitFetch(p.folder()), refused('offline'));
  run(p.primary, 'remote', 'set-url', 'origin', 'http://test:invented-word@127.0.0.1:1/x.git');
  await assert.rejects(gitFetch(p.folder()), (e: unknown) => {
    refused('offline')(e);
    assert.doesNotMatch((e as GitRefused).detail!, /invented-word/);
    return true;
  });
  run(p.primary, 'remote', 'remove', 'origin');
  await assert.rejects(gitFetch(p.folder()), refused('no-origin'));
});

test('a partial clone fetches nothing by itself, so its settings start no program there either', posix, async (t) => {
  const p = project(t);
  const ran = join(p.root, 'ran');
  const tool = join(p.root, 'tool');
  writeFileSync(tool, `#!/bin/sh\necho "$*" >> '${ran}'\nexit 1\n`);
  chmodSync(tool, 0o755);
  run(p.lane, 'checkout', '-q', '-b', 'other');
  p.put(join(p.lane, 'a.txt'), 'only here\n');
  run(p.lane, 'commit', '-qam', 'second');
  const blob = run(p.lane, 'rev-parse', 'HEAD:a.txt');
  run(p.lane, 'checkout', '-q', 'work');
  rmSync(join(p.primary, '.git/objects', blob.slice(0, 2), blob.slice(2)));
  for (const [key, value] of [
    ['core.repositoryformatversion', '1'],
    ['extensions.partialClone', 'origin'],
    ['remote.origin.promisor', 'true'],
    ['core.sshCommand', tool],
    ['remote.origin.url', 'ssh://host.invalid/x.git'],
  ])
    run(p.primary, 'config', key!, value!);
  await assert.rejects(gitSwitch(p.folder(), 'other'), refused('partial'));
  // Reading the state is enough when the branch stands on something that is not here.
  const tree = run(p.lane, 'rev-parse', 'other^{tree}');
  rmSync(join(p.primary, '.git/objects', tree.slice(0, 2), tree.slice(2)));
  run(p.primary, 'update-ref', 'refs/heads/work', 'other');
  await assert.rejects(gitStatus(p.folder()), refused('failed'));
  assert.equal(existsSync(ran), false, existsSync(ran) ? readFileSync(ran, 'utf8') : '');
});
