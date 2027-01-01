// F-256-T82: documents and pictures about NERV or a project that stand outside NERV and every repository. Invented folders.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { GitFolder } from '../src/git-panel.ts';
import { evidenceOf } from '../src/keeper-evidence.ts';
import { keeperReaders } from '../src/keeper-readers.ts';
import type { Found, Reading } from '../src/keeper.ts';
import { inLanguage } from '../src/notice-italian.ts';
import { strayReading } from '../src/stray-documents.ts';
import { keeperWorld } from './fixtures/keeper-round.ts';

function mac(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-stray-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const write = (path: string, text = 'A lamp.') => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  write('Projects/lamps/.git/HEAD', 'ref');
  write('Projects/lamps/docs/plan.md', 'NERV plan');
  // A worktree has a file in the place of the folder.
  write('Projects/lamps.worktrees/one/.git', 'gitdir: x');
  write('Projects/lamps.worktrees/one/notes.md', 'NERV notes');
  const repos = [{ id: 'lamps', localPath: join(home, 'Projects/lamps') }];
  return { home, write, repos, look: () => strayReading(home, repos) };
}
const found = (r: Reading | undefined): Found[] => {
  assert.ok(r && 'found' in r, JSON.stringify(r));
  return r.found;
};
const subjects = (r: Reading) => found(r).map((f) => f.subject);

test('a document outside is a finding, and one in a repository or a worktree is none', async (t) => {
  const m = mac(t);
  assert.deepEqual(found(await m.look()), []);
  m.write('Projects/plan.md');
  m.write('Projects/previews/page.html');
  m.write('Projects/tool.mjs');
  m.write('.claude/plans/quiet-lamp.md', 'How NERV gets a new lamp');
  m.write('Downloads/review.txt', 'from github.com/voidbrain/lamps');
  assert.deepEqual(subjects(await m.look()), [
    '~/.claude/plans/quiet-lamp.md',
    '~/Downloads/review.txt',
    '~/Projects/plan.md',
    '~/Projects/previews/page.html',
  ]);
});

test('a picture outside is a finding too', async (t) => {
  const m = mac(t);
  m.write('Projects/mock.png');
  m.write('Desktop/NERV summary.svg', '<svg/>');
  m.write('Desktop/lamps-page.jpg');
  const all = found(await m.look());
  assert.deepEqual(
    all.map((f) => f.subject),
    ['~/Desktop/lamps-page.jpg', '~/Desktop/NERV summary.svg', '~/Projects/mock.png'],
  );
  // Plain code cannot see what a picture shows.
  assert.match(all[0]!.clears, /private-notes/);
});

test('what is about none of our projects is nobody’s business here', async (t) => {
  const m = mac(t);
  m.write('Downloads/recipe.md', 'Soup, and the nerves it takes.');
  m.write('Documents/holiday.png');
  m.write('Documents/clamps.md', 'About clamps.');
  assert.deepEqual(found(await m.look()), []);
});

test('a private one goes to NERV’s own folder, never to Git, and nothing it says is kept', async (t) => {
  const m = mac(t);
  m.write('Projects/letter.md', 'Write to someone@example.org about the lamp');
  m.write('Projects/private-plan.md');
  m.write('Projects/open.md');
  const [letter, open, named] = found(await m.look());
  for (const f of [letter!, named!]) {
    assert.match(f.what, /private/);
    assert.match(f.clears, /~\/\.nerv\/private-notes, never to Git/);
    assert.doesNotMatch(f.clears, /repository|docs\//);
  }
  assert.doesNotMatch(JSON.stringify(letter), /example\.org|someone/);
  assert.match(open!.clears, /repository/);
  // There it is found no more.
  rmSync(join(m.home, 'Projects/letter.md'));
  m.write('.nerv/private-notes/letter.md', 'Write to someone@example.org about NERV');
  assert.deepEqual(subjects(await m.look()), ['~/Projects/open.md', '~/Projects/private-plan.md']);
});

test('one that is linked, or left out with a reason, is no finding; without a reason it is', async (t) => {
  const m = mac(t);
  symlinkSync(join(m.home, 'Projects/lamps/docs/plan.md'), join(m.home, 'Projects/plan.md'));
  m.write('Projects/old.md');
  m.write('Projects/kept.md');
  m.write('.nerv/stray-documents.json', '{"~/Projects/kept.md":"The printer reads it there","~/Projects/old.md":" "}');
  assert.deepEqual(subjects(await m.look()), ['~/Projects/old.md']);
  for (const wrong of ['not json', '[]', 'null']) {
    m.write('.nerv/stray-documents.json', wrong);
    assert.ok('unread' in (await m.look()), wrong);
  }
});

// Node's chmod takes no right to read away on Windows.
const noRights = process.platform === 'win32' && 'Windows: chmod closes no folder';
test('a folder that cannot be read is said, and what the others hold is still found', { skip: noRights }, async (t) => {
  const m = mac(t);
  m.write('Projects/plan.md');
  m.write('Downloads/x.md');
  m.write('Projects/closed/y.md');
  const closed = ['Downloads', 'Projects/closed'].map((p) => join(m.home, p));
  for (const path of closed) chmodSync(path, 0);
  const read = await m.look();
  for (const path of closed) chmodSync(path, 0o700);
  assert.deepEqual(subjects(read), ['~/Downloads', '~/Projects/closed', '~/Projects/plan.md']);
  assert.match(found(read)[0]!.what, /cannot be read/);
  assert.match(found(read)[1]!.what, /cannot be read/);
});

test('no repository known: nobody can say what is outside', async (t) => {
  assert.ok('unread' in (await strayReading(mac(t).home, [])));
});

test('the join: the nightly look of NERV finds it, no job starts, and the owner is asked once in his language', async (t) => {
  const m = mac(t);
  m.write('Projects/plan.md');
  m.write('Projects/mock.png');
  const no = async () => ({ state: 'failed' as const, reason: 'invented silence' });
  const repo = m.repos[0] as GitFolder['repo'];
  const readers = keeperReaders({
    index: { liveIndexHealth: no, liveIndexGaps: no },
    folders: () => [{ id: 'lamps', label: 'lamps', path: repo.localPath, kind: 'primary', repo }],
    known: () => ['nerv'],
    clones: join(m.home, 'none'),
    gh: async () => '[]',
    home: m.home,
  });
  assert.equal((await readers.look('nerv', { night: false }))['stray-documents'], undefined);
  assert.equal((await readers.look('lamps', { night: true }))['stray-documents'], undefined);
  const reading = (await readers.look('nerv', { night: true }))['stray-documents'];
  assert.equal(found(reading).length, 2);

  const asked: string[][] = [];
  const s = keeperWorld({
    evidence: (ask) => evidenceOf(s.db, async (args) => (asked.push(args), '[]'), ask),
  });
  s.look('nerv', 'stray-documents', reading!);
  await s.tick('2030-03-10T02:00:00Z');
  await s.tick('2030-03-10T10:00:00Z');
  await s.tick('2030-03-11T10:00:00Z');
  assert.deepEqual(s.offered(), []);
  assert.deepEqual(asked, [], 'GitHub hears nothing of it');
  assert.deepEqual(
    s.outcome('nerv').map((o) => o.outcome),
    ['owner', 'owner'],
  );
  assert.equal(s.told.length, 1);
  assert.match(s.told[0]!, /~\/Projects\/mock\.png, ~\/Projects\/plan\.md/);
  const { why, what } = s.outcome('nerv')[0]!;
  for (const text of [why!, what]) assert.notEqual(inLanguage(text, 'it'), text);
});
