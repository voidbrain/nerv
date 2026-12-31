/** F-174-T83: NERV's installed folder is shown in a place of its own, read-only. Every folder and file here is invented. */
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  filePlaces,
  FilesRefused,
  filesOfProject,
  listFolder,
  locate,
  readShownFile,
  shownFile,
  writeShownFile,
  type FileRoots,
} from '../src/files.ts';
import { uploadFile } from '../src/file-upload.ts';
import { terminalFolder } from '../web/src/window-title.ts';

const PLACE = 'nerv-app';

function mac(t: TestContext) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'nerv-install-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const install = join(home, '.nerv-app');
  const put = (path: string, text = 'invented') => {
    const at = join(root, path);
    mkdirSync(dirname(at), { recursive: true });
    writeFileSync(at, text);
    return at;
  };
  put('home/.nerv-app/package.json', '{"name":"invented"}\n');
  put('home/.nerv-app/src/cli.ts', 'export const x = 1;\n');
  put('home/.nerv-app/.env', 'TOKEN=invented');
  put('home/.nerv-app/.git/config', 'invented');
  put('home/.nerv-app/server.pem', 'invented');
  put('home/.nerv-app/.claude/settings.local.json', '{}');
  put('home/Desktop/a.txt');
  put('home/outside/o.txt');
  symlinkSync(join(home, 'outside'), join(install, 'out-link'));
  symlinkSync(join(install, 'src'), join(install, 'in-link'));
  const roots: FileRoots = {
    home,
    projects: [],
    denied: [join(home, '.nerv'), install],
    install,
  };
  return { home, install, roots, put };
}
const refused = (code: FilesRefused['code']) => (e: unknown) => e instanceof FilesRefused && e.code === code;

test('the tree has a read-only place for the installed folder, and only where one is installed', (t) => {
  const m = mac(t);
  const place = filePlaces(m.roots).find((p) => p.id === PLACE);
  assert.equal(place?.readOnly, true);
  assert.equal(
    filePlaces({ ...m.roots, install: undefined }).some((p) => p.id === PLACE),
    false,
  );
});

test('the place lists and opens the installed folder, and leaves out keys, git, hidden names and links', async (t) => {
  const m = mac(t);
  const listing = await listFolder(m.roots, { place: PLACE, path: '' });
  assert.deepEqual(
    listing.entries.map((e) => e.name),
    ['src', 'package.json'],
  );
  assert.deepEqual(
    (await listFolder(m.roots, { place: PLACE, path: 'src' })).entries.map((e) => e.name),
    ['cli.ts'],
  );
  const read = await readShownFile(m.roots, { place: PLACE, path: 'src/cli.ts' });
  assert.ok('text' in read && read.text.includes('export const x'));
  const hidden = ['.env', '.git/config', 'server.pem', '.claude/settings.local.json'];
  for (const path of [...hidden, 'out-link/o.txt', 'in-link/cli.ts'])
    await assert.rejects(readShownFile(m.roots, { place: PLACE, path }), refused('not-shown'), path);
  await assert.rejects(listFolder(m.roots, { place: PLACE, path: 'out-link' }), refused('not-shown'));
  await assert.rejects(listFolder(m.roots, { place: PLACE, path: '.git' }), refused('not-shown'));
});

test('the place is never reached from another place or through "Open folder"', async (t) => {
  const m = mac(t);
  await assert.rejects(listFolder(m.roots, { place: 'home', path: '.nerv-app' }), refused('not-shown'));
  await assert.rejects(readShownFile(m.roots, { place: 'home', path: '.nerv-app/package.json' }), refused('not-shown'));
  // Without an install folder in the roots, the place does not exist.
  await assert.rejects(listFolder({ ...m.roots, install: undefined }, { place: PLACE, path: '' }), refused('gone'));
});

test('a terminal, an agent, a job or a database reader cannot take a path from the place', async (t) => {
  const m = mac(t);
  const at = { place: PLACE, path: 'src/cli.ts' };
  await assert.rejects(locate(m.roots, at, 'file'), refused('not-shown'));
  await assert.rejects(locate(m.roots, { place: PLACE, path: 'src' }, 'folder'), refused('not-shown'));
  await assert.rejects(shownFile(m.roots, at), refused('not-shown'));
  await assert.rejects(
    filesOfProject(m.roots, PLACE, () => true),
    refused('not-shown'),
  );
});

test('nothing is written in the place: not a save, not an upload', async (t) => {
  const m = mac(t);
  const file = join(m.install, 'src/cli.ts');
  const before = readFileSync(file, 'utf8');
  await assert.rejects(writeShownFile(m.roots, { place: PLACE, path: 'src/cli.ts' }, 'x', 'v'), refused('read-only'));
  await assert.rejects(
    uploadFile(m.roots, { place: PLACE, path: 'src', name: 'new.txt', bytes: Buffer.from('x') }),
    refused('read-only'),
  );
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.throws(() => readFileSync(join(m.install, 'src/new.txt')));
});

test('the installed folder’s place keeps the data folder closed when it lies inside', async (t) => {
  const m = mac(t);
  m.put('home/.nerv-app/data/nerv.sqlite');
  m.put('home/.nerv-app/data/notes.txt');
  const roots = { ...m.roots, denied: [join(m.install, 'data'), m.install] };
  assert.deepEqual(
    (await listFolder(roots, { place: PLACE, path: '' })).entries.map((e) => e.name),
    ['src', 'package.json'],
  );
  await assert.rejects(listFolder(roots, { place: PLACE, path: 'data' }), refused('not-shown'));
  await assert.rejects(readShownFile(roots, { place: PLACE, path: 'data/notes.txt' }), refused('not-shown'));
});

test('the installed folder’s place is closed when the data folder is the same one or contains it', async (t) => {
  const m = mac(t);
  m.put('home/.nerv/notes.txt');
  const data = join(m.home, '.nerv');
  const link = join(m.home, 'app-link');
  symlinkSync(data, link);
  m.put('home/.nerv/app/notes.txt');
  const inData = join(data, 'app');
  for (const [install, denied] of [
    [link, [data, link]],
    [data, [data, data]],
    [inData, [data, inData]],
  ] as const) {
    const roots = { ...m.roots, install, denied };
    await assert.rejects(listFolder(roots, { place: PLACE, path: '' }), refused('not-shown'), install);
    await assert.rejects(readShownFile(roots, { place: PLACE, path: 'notes.txt' }), refused('not-shown'), install);
  }
});

test('an install path that is a link to the program still opens it, and the data folder stays closed', async (t) => {
  const m = mac(t);
  const link = join(m.home, 'app-link');
  symlinkSync(m.install, link);
  const roots = { ...m.roots, install: link, denied: [join(m.home, '.nerv'), link] };
  assert.deepEqual(
    (await listFolder(roots, { place: PLACE, path: '' })).entries.map((e) => e.name),
    ['src', 'package.json'],
  );
});

test('a second name of a file of the data folder does not open, and a token in a text is hidden', async (t) => {
  const m = mac(t);
  linkSync(m.put('home/.nerv/key.txt', 'data'), join(m.install, 'second.txt'));
  await assert.rejects(readShownFile(m.roots, { place: PLACE, path: 'second.txt' }), refused('not-shown'));
  const token = ['ghp', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8'].join('_');
  m.put('home/.nerv-app/notes.txt', `the token is ${token}\n`);
  const read = await readShownFile(m.roots, { place: PLACE, path: 'notes.txt' });
  assert.ok('text' in read && !read.text.includes(token), 'the token is not shown');
});

test('a terminal opens in the folder that was pressed, and never in one of the same name elsewhere', () => {
  assert.deepEqual(terminalFolder({ place: 'project:alpha', path: 'src' }), { folder: 'alpha', within: 'src' });
  assert.deepEqual(terminalFolder({ place: 'home', path: 'a/b' }), { folder: 'home', within: 'a/b' });
  assert.deepEqual(terminalFolder({ place: 'desktop', path: 'x' }), { folder: 'home', within: 'Desktop/x' });
  for (const path of ['', 'src']) assert.equal(terminalFolder({ place: PLACE, path }), null);
  assert.equal(terminalFolder({ place: 'a-place-to-come', path: '' }), null);
});
