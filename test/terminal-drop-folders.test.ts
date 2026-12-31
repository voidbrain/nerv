/** B-654: a folder, a Desktop that a cloud drive keeps, and a file beside a huge folder are found when they are dropped. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { answerDropped, dropRoots, findDropped, readDropped, spotlightQuery } from '../src/terminal-drop.ts';
import { droppedItems } from '../web/src/terminal-dropped.ts';
import { mac } from './fixtures/drop-home.ts';

/** What the page tells of a dropped folder: its name and names in it, `whole` when these are all. */
const folder = (name: string, children: string[], whole = true) => ({ name, children, whole });
/** Desktop in a cloud drive's folder, as OneDrive or iCloud Drive keep it. */
function inCloud(m: ReturnType<typeof mac>, name = 'Desktop', drive = 'CloudStorage/Drive-Invented') {
  const real = join(m.home, 'Library', drive, name);
  mkdirSync(real, { recursive: true });
  symlinkSync(real, join(m.home, name));
  return `Library/${drive}/${name}`;
}

test('B-654: one huge folder does not use up the search of the others', async (t) => {
  const m = mac(t);
  for (let i = 0; i < 300; i++) m.put(`code/relay.worktrees/fix/n${i % 20}/${i}.txt`);
  const roots = dropRoots(m.folders, m.folders[1]!);
  for (const path of ['Desktop/a.txt', 'Downloads/b.txt', 'code/relay/c.txt', 'Documents/d.txt']) {
    const at = m.put(path);
    const r = await findDropped(m.dropped(path.split('/').at(-1)!), roots, { entries: 100 });
    assert.deepEqual([r.paths, r.partial], [[at], true], path);
  }
  const deep = m.put('code/relay.worktrees/fix/z/deep.txt');
  const r = await findDropped(m.dropped('deep.txt'), roots, { entries: 400 });
  assert.deepEqual([r.paths, r.partial], [[deep], false], 'what the small folders leave goes to the large one');
});

for (const drive of ['CloudStorage/Drive-Invented', 'Mobile Documents/com~invented~Docs'])
  test(`B-654: Desktop kept in ${drive.split('/')[0]} is searched, under its short path`, async (t) => {
    const m = mac(t);
    const real = inCloud(m, 'Desktop', drive);
    m.put(`${real}/a.txt`);
    m.put(`${real}/deep/b.txt`);
    m.put(`${real}/.hidden/c.txt`);
    m.put(`${real}/Library/d.txt`);
    m.put(`${real}/node_modules/e.txt`);
    m.put(`Library/${drive}/Elsewhere/f.txt`);
    const roots = dropRoots(m.folders, m.folders[0]!);
    const indexed = (path: string) => ({ spotlight: async () => [join(m.home, path)] });
    for (const [path, short] of [
      ['a.txt', 'Desktop/a.txt'],
      ['deep/b.txt', 'Desktop/deep/b.txt'],
      ['.hidden/c.txt', ''],
      ['Library/d.txt', ''],
      ['node_modules/e.txt', ''],
      ['../Elsewhere/f.txt', ''],
    ] as const)
      for (const limit of [{}, indexed(`${real}/${path}`)]) {
        const r = await findDropped(m.dropped(path.split('/').at(-1)!), roots, limit);
        assert.deepEqual(r.paths, short ? [join(m.home, short)] : [], path);
      }
  });

test('B-654: nothing else under Library opens', async (t) => {
  const m = mac(t);
  m.put('Library/Keys/a.txt');
  m.put('Library/CloudStorage/a.txt');
  m.put('Library/CloudStorage/.hidden/Documents/a.txt');
  m.put('Library/CloudStorage/Drive/code/a.txt');
  symlinkSync(join(m.home, 'Library/Keys'), join(m.home, 'Desktop'));
  symlinkSync(join(m.home, 'Library/CloudStorage'), join(m.home, 'Downloads'));
  symlinkSync(join(m.home, 'Library/CloudStorage/.hidden/Documents'), join(m.home, 'Documents'));
  symlinkSync(join(m.home, 'Library/CloudStorage/Drive/code'), join(m.home, 'code'));
  const repo = { id: 'relay', label: 'relay', path: join(m.home, 'code'), readOnly: true as const };
  const roots = dropRoots([m.folders[0]!, repo], repo);
  assert.deepEqual((await findDropped(m.dropped('a.txt'), roots)).paths, []);
});

test(
  'B-654: the search never opens a file, so none is brought down from a cloud drive',
  { skip: process.getuid?.() === 0 || process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    const real = inCloud(m);
    chmodSync(m.put(`${real}/a.txt`), 0);
    const r = await findDropped(m.dropped('a.txt'), dropRoots(m.folders, m.folders[0]!));
    assert.deepEqual([r.paths, r.unread], [[join(m.home, 'Desktop/a.txt')], []]);
  },
);

test('B-654: what Spotlight names is taken only where NERV may look, with the same size and date', async (t) => {
  const m = mac(t);
  const roots = dropRoots(m.folders, m.folders[0]!);
  const seen = {
    'Downloads/deep/a.txt': 1,
    'a.txt': 1,
    'Pictures/a.txt': 0,
    'Library/a.txt': 0,
    '.ssh/a.txt': 0,
    'Desktop/.hidden/a.txt': 0,
    'code/relay/node_modules/a.txt': 0,
  };
  const all = Object.keys(seen).map((path) => m.put(path));
  m.put('Desktop/a.txt', 'another text');
  // The walk would find the same: these folders can no longer be listed.
  const open = () => Promise.reject(new Error('The walk began.'));
  const spotlight = async () => [...all, join(m.home, 'Desktop/a.txt'), join(m.home, 'Desktop/gone/a.txt')];
  const r = await findDropped(m.dropped('a.txt'), roots, { spotlight, open });
  const wanted = Object.entries(seen).flatMap(([path, yes]) => (yes ? [join(m.home, path)] : []));
  assert.deepEqual([r.paths.sort(), r.partial], [wanted.sort(), false]);
});

test('B-654: a link that Spotlight names, or that lies on the way, is not followed', async (t) => {
  const m = mac(t);
  m.put('.ssh/key.txt');
  mkdirSync(join(m.home, 'Desktop'));
  symlinkSync(join(m.home, '.ssh'), join(m.home, 'Desktop/link'));
  symlinkSync(join(m.home, '.ssh/key.txt'), join(m.home, 'Desktop/key.txt'));
  const spotlight = async () => ['Desktop/link/key.txt', 'Desktop/key.txt'].map((path) => join(m.home, path));
  const roots = dropRoots(m.folders, m.folders[0]!);
  assert.deepEqual((await findDropped(m.dropped('key.txt'), roots, { spotlight })).paths, []);
});

test('B-654: the walk follows when Spotlight finds nothing, fails or does not answer', async (t) => {
  const m = mac(t);
  const at = m.put('Downloads/deep/a.txt');
  const roots = dropRoots(m.folders, m.folders[0]!);
  for (const [what, spotlight] of [
    ['nothing', async () => []],
    ['a file that is gone', async () => [join(m.home, 'Desktop/a.txt')]],
    ['a failure', () => Promise.reject(new Error('off'))],
    ['silence', () => new Promise<string[]>(() => {})],
  ] as const) {
    const started = Date.now();
    const r = await findDropped(m.dropped('a.txt'), roots, { spotlight });
    assert.deepEqual([r.paths, r.partial], [[at], false], what);
    assert.ok(Date.now() - started < 4000, `${what}: ${Date.now() - started} ms`);
  }
});

test("B-654: a file's name is only a name in the question to Spotlight", () => {
  assert.equal(spotlightQuery('plan.stl'), 'kMDItemFSName == "plan.stl"');
  assert.equal(spotlightQuery('a" || kMDItemFSName == "*'), 'kMDItemFSName == "a\\" || kMDItemFSName == \\"\\*"');
  assert.equal(spotlightQuery('a\\"?.txt'), 'kMDItemFSName == "a\\\\\\"\\?.txt"');
});

test('B-654: a dropped folder is told by its name and what lies in it', async (t) => {
  const m = mac(t);
  m.put('Downloads/plans/a.txt');
  m.put('Downloads/plans/.DS_Store');
  m.put('Downloads/plans/sub/b.txt');
  m.put('Desktop/plans/a.txt');
  m.put('Desktop/plans/c.txt');
  m.put('Pictures/plans/d.txt');
  m.put('Documents/plans', 'a file, no folder');
  mkdirSync(join(m.home, 'Documents/old/plans'), { recursive: true });
  const roots = dropRoots(m.folders, m.folders[0]!);
  const [desktop, downloads, empty] = ['Desktop/plans', 'Downloads/plans', 'Documents/old/plans'].map((p) =>
    join(m.home, p),
  );
  for (const [what, children, whole, wanted] of [
    ['all that lies in it', ['sub', 'a.txt'], true, [downloads]],
    ['some of it', ['c.txt'], false, [desktop]],
    ['some that two have', ['a.txt'], false, [desktop, downloads]],
    ['all, and two have more than that', ['a.txt'], true, []],
    ['an empty one', [], true, [empty]],
    ['one that could not be read', [], false, [desktop, downloads, empty]],
    ['one that lies elsewhere', ['d.txt'], true, []],
  ] as const) {
    const walked = await findDropped(folder('plans', [...children], whole), roots);
    assert.deepEqual([walked.paths, walked.partial], [wanted, false], what);
    const spotlight = async () => ['Pictures/plans', 'Documents/plans'].map((p) => join(m.home, p)).concat(downloads!);
    const asked = await findDropped(folder('plans', [...children], whole), roots, { spotlight });
    if (wanted.includes(downloads as never)) assert.deepEqual(asked.paths, [downloads], `Spotlight: ${what}`);
  }
});

test('B-654: a link in a folder does not hide it, whether the browser names links or not', async (t) => {
  const m = mac(t);
  m.put('Desktop/plans/a.txt');
  symlinkSync(join(m.home, 'Desktop/plans/a.txt'), join(m.home, 'Desktop/plans/link.txt'));
  const roots = dropRoots(m.folders, m.folders[0]!);
  for (const children of [['a.txt'], ['a.txt', 'link.txt']])
    assert.deepEqual((await findDropped(folder('plans', children), roots)).paths, [join(m.home, 'Desktop/plans')]);
});

test('B-654: a folder lying in the home folder, and a searched folder itself, are found; a closed one is not', async (t) => {
  const m = mac(t);
  m.put('Projects/a.txt');
  m.put('Desktop/b.txt');
  m.put('Library/c.txt');
  m.put('.ssh/key');
  m.put('Downloads/node_modules/d.txt');
  const roots = dropRoots(m.folders, m.folders[0]!);
  const paths = async (name: string, child: string) => (await findDropped(folder(name, [child]), roots)).paths;
  assert.deepEqual(await paths('Projects', 'a.txt'), [join(m.home, 'Projects')]);
  assert.deepEqual(await paths('Desktop', 'b.txt'), [join(m.home, 'Desktop')]);
  assert.deepEqual(await paths('Library', 'c.txt'), []);
  assert.deepEqual(await paths('.ssh', 'key'), []);
  assert.deepEqual(await paths('node_modules', 'd.txt'), []);
});

test(
  'B-654: the path of a folder is quoted as that of a file, and an unsafe one refused',
  { skip: process.platform === 'win32' },
  async (t) => {
    const m = mac(t);
    const real = inCloud(m);
    m.put(`${real}/it's $(one)/a.txt`);
    m.put('Downloads/x\x1b[201~\r/a.txt');
    const roots = dropRoots(m.folders, m.folders[0]!);
    const answer = (name: string) => answerDropped(folder(name, ['a.txt']), roots, m.home, '/bin/zsh');
    assert.deepEqual((await answer("it's $(one)")).found, [
      { label: "~/Desktop/it's $(one)", text: `'${m.home}/Desktop/it'\\''s $(one)' ` },
    ]);
    const unsafe = await answer('x\x1b[201~\r');
    assert.deepEqual([unsafe.found, unsafe.unsafe], [[], true]);
  },
);

test('B-654: what the page sends is a file or a folder, and nothing else', () => {
  const file = { name: 'a.txt', size: 1, modified: 2 };
  const plans = folder('plans', ['a.txt', 'sub'], false);
  assert.deepEqual(readDropped({ ...file }), file);
  assert.deepEqual(readDropped({ ...plans }), plans);
  assert.deepEqual(readDropped(folder('plans', [])), folder('plans', []));
  for (const wrong of [
    {},
    { name: 'plans' },
    { ...plans, size: 1 },
    { ...file, whole: true },
    { ...plans, whole: 'yes' },
    { ...plans, children: 'a.txt' },
    { ...plans, children: { length: 0 } },
    { ...plans, children: [1] },
    { ...plans, children: [''] },
    { ...plans, children: ['..'] },
    { ...plans, children: ['a/b'] },
    { ...plans, children: ['a\0b'] },
    { ...plans, children: ['n'.repeat(256)] },
    { ...plans, children: Array.from({ length: 31 }, (_, i) => `${i}`) },
    ...['', '.', '..', 'a/b', 'a\0b', 'n'.repeat(256), 7].flatMap((name) => [
      { ...plans, name },
      { ...file, name },
    ]),
  ])
    assert.equal(readDropped(wrong), undefined, JSON.stringify(wrong));
});

test('B-654: a folder is certain only when Spotlight names it and no other of that name', async (t) => {
  const m = mac(t);
  const at = dirname(m.put('code/relay/src/index.ts'));
  const other = dirname(m.put('code/relay.worktrees/fix/src/index.ts'));
  const closed = dirname(m.put('Library/Keys/src/other.ts'));
  const file = m.put('Pictures/src', 'a file, no folder');
  // In the home folder: the worktree, where the dropped one lies, is not searched.
  const roots = dropRoots(m.folders, m.folders[0]!);
  const unsure = async (named: (() => Promise<string[]>) | undefined, children = ['index.ts']) => {
    const r = await findDropped(folder('src', children), roots, { ...(named && { spotlight: named }) });
    assert.equal(JSON.stringify(r).includes('Library'), false, 'where a closed one is, is not said');
    return [r.paths, r.unsure];
  };
  assert.deepEqual(await unsure(async () => [at]), [[at], undefined]);
  assert.deepEqual(await unsure(async () => [file, at]), [[at], undefined], 'a file of that name is no folder');
  assert.deepEqual(await unsure(async () => [at, join(m.home, 'gone/src')]), [[at], undefined], 'nor one that is gone');
  assert.deepEqual(await unsure(async () => [at, other]), [[at], true], 'another with the same names in it');
  assert.deepEqual(await unsure(async () => [closed, at]), [[at], true], 'another in a closed folder');
  assert.deepEqual(await unsure(async () => [other]), [[at], true], 'only the other is named');
  assert.deepEqual(await unsure(async () => []), [[at], true], 'nothing is named');
  assert.deepEqual(await unsure(undefined), [[at], true], 'no Spotlight');
  assert.deepEqual(await unsure(() => Promise.reject(new Error('off'))), [[at], true], 'Spotlight is off');
  assert.deepEqual(await unsure(() => new Promise(() => {})), [[at], true], 'Spotlight is silent');
  m.put('Desktop/a.txt');
  assert.equal((await findDropped(m.dropped('a.txt'), roots)).unsure, undefined, 'a file has its size and date');
});

test('B-654: a folder of which only the name is known is never certain', async (t) => {
  const m = mac(t);
  const at = join(m.home, 'Desktop/empty');
  mkdirSync(at, { recursive: true });
  const r = await findDropped(folder('empty', []), dropRoots(m.folders, m.folders[0]!), {
    spotlight: async () => [at],
  });
  assert.deepEqual([r.paths, r.unsure], [[at], true]);
});

test('B-654: a slow folder deep in the Desktop is named itself, not the whole Desktop', async (t) => {
  const m = mac(t);
  const [deep, at] = [m.put('Desktop/slow/a.txt'), m.put('Downloads/a.txt')];
  const slow = join(m.home, 'Desktop/slow');
  const r = await findDropped(m.dropped('a.txt'), dropRoots(m.folders, m.folders[0]!), {
    spotlight: async () => [deep, at],
    skip: [slow],
  });
  assert.deepEqual([r.paths, r.silent], [[at], [slow]]);
});

test('B-654: what is neither a file nor a folder is said, and the rest is taken', async () => {
  const words = { tmDropMany: 'many {n}', tmDropFiles: 'only files and folders' };
  const file = { name: 'a.txt', size: 1, lastModified: 2 };
  const item = (got: unknown) =>
    ({ webkitGetAsEntry: () => null, getAsFile: () => got }) as unknown as DataTransferItem;
  const some = droppedItems([item(null), item(file)], words);
  assert.deepEqual(
    (await some.asks).map((x) => x.name),
    ['a.txt'],
  );
  assert.deepEqual([...some.said], ['only files and folders']);
  assert.deepEqual([...droppedItems([item(file)], words).said], []);
});
