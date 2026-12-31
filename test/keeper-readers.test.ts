// F-256-T12: what the keeper reads from the live index's clones, with an invented template and project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { mainOf } from '../src/keeper-clones.ts';
import { serviceReading } from '../src/keeper-service.ts';
import { outcomeReading } from '../src/keeper-outcomes.ts';
import { cloneReadings, folderReading, keeperReaders } from '../src/keeper-readers.ts';
import { finishedFolders } from '../src/finished-folders.ts';
import { looksAt } from '../src/keeper-duties.ts';
import { type Reading } from '../src/keeper.ts';
import type { WorkGraphData } from '../src/live-index.ts';
import { gitProject, run } from './fixtures/git-project.ts';

// The invented repositories are their own, also when a job runs this file with its own Git settings.
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];

const found = (r: Reading | undefined) => (r && 'found' in r ? r.found : assert.fail(`not read: ${JSON.stringify(r)}`));
const unread = (r: Reading | undefined) => (r && 'unread' in r ? r.unread : assert.fail(`read: ${JSON.stringify(r)}`));

/** Bare clones as the live index keeps them: `write` commits files on a repository's main, with a tag when named. */
function clones() {
  const root = mkdtempSync(join(tmpdir(), 'nerv-keeper-'));
  const write = (repo: string, files: Record<string, string | null>, tag?: string) => {
    const work = join(root, 'work', repo);
    mkdirSync(work, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], {
        cwd: work,
        stdio: 'pipe',
      });
    git('init', '-q', '-b', 'main');
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      if (text === null) rmSync(join(work, path));
      else writeFileSync(join(work, path), text);
    }
    git('add', '-A');
    git('commit', '-qm', 'x');
    if (tag) git('tag', tag);
    git('push', '-q', '--tags', '--force', bare(repo), 'main');
  };
  const bare = (repo: string) => {
    const path = join(root, `${repo}.git`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', path]);
    return path;
  };
  return { root, write, remove: () => rmSync(root, { recursive: true, force: true }) };
}
const stamp = (version = '3.1.0') =>
  JSON.stringify({
    template: { repo: 'https://example.invalid/team/template' },
    version,
    copied: { 'tools/one.mjs': 'core/tools/one.mjs', 'tools/two.mjs': 'core/tools/two.mjs' },
  });
const project = {
  '.harness.json': stamp(),
  'tools/one.mjs': 'one\n',
  'tools/two.mjs': 'two\n',
  'docs/rules-enforced.json': '{"open":0}',
  'tools/rules-enforced.json': '{"open":0}',
};

test('F-256-T12: a copied file changed or gone is a finding until it is the template’s again', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', project);
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['copied-files']), []);
  c.write('alpha', { 'tools/one.mjs': 'mine\n', 'tools/two.mjs': null });
  const [f, ...more] = found((await cloneReadings(c.root, 'alpha'))['copied-files']);
  assert.equal(more.length, 0);
  assert.match(f!.what, /2 copied files.*tools\/one\.mjs, tools\/two\.mjs/);
  c.write('alpha', { 'tools/one.mjs': 'one\n', 'tools/two.mjs': 'two\n' });
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['copied-files']), []);
});

test('F-256-T12: a harness behind the newest release of its template is a finding until it is reconciled', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', project);
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['harness-version']), []);
  c.write('template', { note: 'x' }, 'v3.10.0');
  c.write('template', { note: 'y' }, 'v4.0.0-beta.1');
  const [f] = found((await cloneReadings(c.root, 'alpha'))['harness-version']);
  assert.match(f!.what, /3\.1\.0.*3\.10\.0/);
  c.write('alpha', { '.harness.json': stamp('3.10.0') });
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['harness-version']), []);
});

test('F-256-T12: open rules of the project and of the harness are one finding until none is open', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', { ...project, 'docs/rules-enforced.json': '{"open":2}', 'tools/rules-enforced.json': '{"open":1}' });
  assert.match(found((await cloneReadings(c.root, 'alpha'))['rules-open'])[0]!.what, /3 rules/);
  // The instructions of the procedure pages count too, from the harness that has a number for them (F-173-T23 there).
  c.write('alpha', {
    ...project,
    'docs/rules-enforced.json': '{"open":0,"openProcedures":1}',
    'tools/rules-enforced.json': '{"open":0,"openProcedures":88}',
  });
  assert.match(found((await cloneReadings(c.root, 'alpha'))['rules-open'])[0]!.what, /89 instructions/);
  // A check of the harness that does not run in this project yet is open too, and says where its step stands.
  c.write('alpha', {
    ...project,
    'docs/rules-enforced.json': '{"open":0,"notRunning":{"0badc0de":"F-001-T02"}}',
    'tools/rules-enforced.json': '{"open":0}',
  });
  const [waits] = found((await cloneReadings(c.root, 'alpha'))['rules-open']);
  assert.match(
    waits?.what ?? '',
    /^1 check that does not run here yet; notRunning in docs\/rules-enforced\.json names its step\.$/,
  );
  c.write('alpha', { 'docs/rules-enforced.json': '{"open":2,"notRunning":{"0badc0de":"F-001-T02"}}' });
  const [both] = found((await cloneReadings(c.root, 'alpha'))['rules-open']);
  assert.match(both!.what, /^2 rules with no check and nobody who judges\. 1 check that/);
  c.write('alpha', { 'docs/rules-enforced.json': '{"open":0,"notRunning":3}' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['rules-open']));
  c.write('alpha', { 'tools/rules-enforced.json': '{"open":0,"openProcedures":"few"}' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['rules-open']));
  c.write('alpha', project);
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['rules-open']), []);
});

test('F-256-T12: a clone, a template version or a file that cannot be read is unread, never in order', async (t) => {
  const c = clones();
  t.after(c.remove);
  const none = await cloneReadings(c.root, 'alpha');
  assert.ok(unread(none['copied-files']) && unread(none['rules-open']) && unread(none['harness-version']));
  c.write('alpha', project);
  assert.match(unread((await cloneReadings(c.root, 'alpha'))['copied-files']), /template/);
  assert.match(unread((await cloneReadings(c.root, 'alpha'))['harness-version']), /./);
  c.write('alpha', { 'docs/rules-enforced.json': '{"open":"none"}' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['rules-open']));
  c.write('alpha', { 'docs/rules-enforced.json': null });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['rules-open']));
  c.write('alpha', { '.harness.json': 'not json' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['copied-files']));
  c.write('alpha', { '.harness.json': '{"version":"3.1.0"}' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['copied-files']));
});

test('F-256-T12: main of a clone moves with a merge, and is null without a clone', async (t) => {
  const c = clones();
  t.after(c.remove);
  assert.equal(await mainOf(c.root, 'alpha'), null);
  c.write('alpha', { a: '1' });
  const before = await mainOf(c.root, 'alpha');
  assert.match(before!, /^[0-9a-f]{40}$/);
  c.write('alpha', { a: '2' });
  assert.notEqual(await mainOf(c.root, 'alpha'), before);
});

test('F-256-T12: finished folders left on disk are a finding; a project git cannot read is unread', async (t) => {
  const p = gitProject();
  t.after(p.remove);
  assert.deepEqual(found(await folderReading(p.folders(), 'relay')), []);
  const done = p.worktree('done', '-b', 'done');
  p.put(join(done, 'done.txt'), 'x\n');
  run(done, 'add', '-A');
  run(done, 'commit', '-qm', 'done');
  run(p.primary, 'merge', '-q', '--no-ff', 'done');
  run(p.primary, 'push', '-q', 'origin', 'main');
  assert.match(found(await folderReading(p.folders(), 'relay'))[0]!.what, /1 folder.*relay\/done/);
  assert.ok(unread(await folderReading(p.folders(), 'elsewhere')), 'NERV knows no folder of that project');
  const gone = { ...p.folders()[0]!, id: 'gone/x', repo: { id: 'gone', localPath: '/nowhere', defaultBranch: 'main' } };
  assert.ok(unread(await folderReading([gone], 'gone')));
  const names: string[] = [];
  await finishedFolders([{ ...gone, kind: 'worktree' }], (repo) => names.push(repo));
  assert.deepEqual(names, ['gone']);
});

test('F-256-T50: a branch with finished work of an open step is a finding after seven days, until somebody can see it', async (t) => {
  const p = gitProject();
  t.after(p.remove);
  const commit = (cwd: string, day: string, subject: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) p.put(join(cwd, path), text);
    run(cwd, 'add', '-A');
    execFileSync('git', ['-C', cwd, 'commit', '-qm', subject], {
      stdio: 'pipe',
      env: { ...process.env, GIT_COMMITTER_DATE: `${day}T10:00:00Z` },
    });
  };
  const step = (id: string, status: string, ...acceptance: string[]) => ({
    [`docs/work/tasks/${id}.json`]: JSON.stringify({ id, status, acceptance }),
  });
  const main = (day: string, subject: string, files: Record<string, string>) => {
    commit(p.primary, day, subject, files);
    run(p.primary, 'push', '-q', 'origin', 'main');
  };
  main('2030-02-01', 'steps', {
    ...step('B-001-T01', 'planned'),
    ...step('B-001-T02', 'closed'),
    ...step('B-001-T03', 'ready', 'Brought in from branch seen'),
  });
  const branch = (name: string, day: string, subject: string, file = `src/${name}.ts`) => {
    run(p.primary, 'checkout', '-q', '-b', name);
    commit(p.primary, day, subject, { [file]: name });
    run(p.primary, 'checkout', '-q', 'main');
  };
  branch('lost', '2030-03-01', 'feat(B-001-T01): lost');
  branch('fresh', '2030-03-05', 'feat(B-001-T01): fresh');
  branch('closed', '2030-03-01', 'feat(B-001-T02): its step is closed');
  branch('seen', '2030-03-01', 'feat(B-001-T03): its step names the branch');
  branch('no-step', '2030-03-01', 'feat: no step');
  branch('unfinished', '2030-03-01', 'wip(B-001-T01): not finished');
  branch('words', '2030-03-01', 'docs(B-001-T01): only words', 'docs/words.md');
  branch('asked', '2030-03-01', 'feat(B-001-T01): its pull request is open');
  branch('rebased', '2030-03-01', 'feat(B-001-T01): came in as another commit');
  main('2030-03-02', 'feat(B-001-T01): came in as another commit', { 'src/rebased.ts': 'repaired' });
  // One that is only at the origin.
  run(p.primary, 'push', '-q', 'origin', 'lost:refs/heads/far');

  let answers = true;
  const look = async (project = 'relay') => {
    const readers = keeperReaders({
      index: {
        liveIndexHealth: async () => ({ state: 'ready', projects: [] }),
        liveIndexGaps: async () => ({ state: 'ready', gaps: [], notServed: [] }),
      },
      folders: () => p.folders(),
      known: () => ['relay'],
      clones: join(p.root, 'clones'),
      gh: async () => {
        if (!answers) throw new Error('invented refusal');
        return '[{"number":7,"updated_at":"2030-03-09T00:00:00Z","ref":"asked"}]';
      },
      now: () => new Date('2030-03-10T12:00:00Z'),
    });
    return ((await readers.look(project, { night: false })) as Record<string, Reading>)['branches-left'];
  };
  const left = found(await look());
  assert.deepEqual(left.map((f) => f.subject).sort(), ['far', 'lost']);
  assert.match(left[0]!.what, /B-001-T01/);
  assert.equal(left[0]!.since, '2030-03-01T10:00:00.000Z');
  assert.ok(unread(await look('elsewhere')), 'NERV knows no folder of that project');
  answers = false;
  assert.ok(unread(await look()), 'which pull requests are open is not known');
  answers = true;
  main('2030-03-03', 'the step names it', step('B-001-T01', 'planned', 'Its work is on the branches lost and far'));
  assert.deepEqual(found(await look()), []);
});

test('F-258-T10: the steps on main that closed without real hours are a finding of the keeper', async (t) => {
  const c = clones();
  t.after(c.remove);
  const step = (hours: object) => ({
    status: 'closed',
    category: 'code',
    effort: { basis: 'x', reviewed: new Date().toISOString().slice(0, 10), ...hours },
  });
  const files = (hours: object) =>
    Object.fromEntries(
      [1, 2, 3, 4, 5].map((n) => [`docs/work/tasks/F-001-T0${n}.json`, JSON.stringify(step(hours), null, 2)]),
    );
  c.write('alpha', { ...project, ...files({}) });
  assert.match(found((await cloneReadings(c.root, 'alpha'))['real-hours'])[0]!.what, /5 of the 5 steps/);
  const through = new Date().toISOString().slice(0, 10);
  c.write('alpha', { 'docs/work/real-hours.json': JSON.stringify({ through }) });
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['real-hours']), [], 'the project says why');
  c.write('alpha', { 'docs/work/real-hours.json': 'not json' });
  assert.ok(unread((await cloneReadings(c.root, 'alpha'))['real-hours']));
  c.write('alpha', { 'docs/work/real-hours.json': null });
  c.write('alpha', files({ actualAgentHours: 1 }));
  assert.deepEqual(found((await cloneReadings(c.root, 'alpha'))['real-hours']), []);
});

test('F-256-T12: the join: index, clones, GitHub and folders give every hourly duty a reading, and a silent source says so', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('template', { 'core/tools/one.mjs': 'one\n', 'core/tools/two.mjs': 'two\n' }, 'v3.1.0');
  c.write('alpha', project);
  const now = new Date('2030-03-10T12:00:00Z');
  const asked: string[][] = [];
  const alpha = { repo: 'alpha', harnessVersion: '3.1.0', lastAudit: null, reviews: [], readAt: now.toISOString() };
  let answers = true;
  const silence = { state: 'failed' as const, reason: 'invented silence' };
  const readers = keeperReaders({
    index: {
      liveIndexHealth: async () => (answers ? { state: 'ready', projects: [alpha] } : silence),
      liveIndexGaps: async () => (answers ? { state: 'ready', gaps: [], notServed: [] } : silence),
    },
    folders: () => [],
    known: () => ['alpha'],
    clones: c.root,
    gh: async (args) => {
      asked.push(args);
      if (!answers) throw new Error('invented refusal');
      return '[{"number":7,"updated_at":"2030-03-01T00:00:00Z"}]';
    },
    now: () => now,
  });
  assert.deepEqual(await readers.projects(), { projects: ['alpha'], complete: true });
  const read = await readers.look('alpha', { night: false });
  assert.deepEqual(
    Object.keys(read).sort(),
    looksAt('alpha')
      .map((d) => d.id)
      .sort(),
  );
  assert.deepEqual(found(read['copied-files']), []);
  assert.equal(found(read['idle-prs'])[0]?.subject, '#7');
  assert.equal(asked.length, 1, 'one request a project');
  answers = false;
  assert.deepEqual(await readers.projects(), { projects: ['alpha'], complete: false });
  const silent = await readers.look('alpha', { night: false });
  for (const d of looksAt('alpha')) assert.ok(unread(silent[d.id]), d.id);
  assert.match(unread(silent['main-ci']), /invented silence/);
  assert.match(unread(silent['idle-prs']), /invented refusal/);
});

test('F-256-T12: a service that runs older code than main is a finding since that code came, until it starts again', async (t) => {
  const c = clones();
  t.after(c.remove);
  const work = join(c.root, 'work', 'alpha');
  const head = () => run(work, 'rev-parse', 'HEAD');
  const at = (seconds: number) => new Date(Date.now() + seconds * 1000);
  c.write('alpha', { 'src/a.mjs': '1', 'docs/a.md': '1' });
  const old = head();
  const started = at(5);
  const read = (when: Date) => serviceReading(c.root, 'alpha', async () => ({ folder: work, started: when }));
  assert.deepEqual(found(await read(started)), []);
  c.write('alpha', { 'docs/a.md': '2' });
  assert.deepEqual(found(await read(started)), [], 'the documents do not run');
  // What the folder's own history says it held when the service started, whatever it holds now.
  await new Promise((done) => setTimeout(done, Math.max(0, started.getTime() - Date.now()) + 1100));
  c.write('alpha', { 'src/a.mjs': '2' });
  const [f] = found(await read(started));
  assert.match(f!.what, new RegExp(`main has newer code`));
  assert.ok(f!.since);
  assert.notEqual(head(), old);
  assert.deepEqual(found(await read(at(5))), []);
});

test('F-256-T12: a service that does not say what it runs is unread', async (t) => {
  const c = clones();
  t.after(c.remove);
  c.write('alpha', { 'src/a.mjs': '1' });
  const work = join(c.root, 'work', 'alpha');
  const read = (folder: string, started: Date) => serviceReading(c.root, 'alpha', async () => ({ folder, started }));
  assert.ok(unread(await read(work, new Date('2001-01-01T00:00:00Z'))), 'started before the history begins');
  assert.ok(unread(await read(join(c.root, 'nowhere'), new Date())));
  assert.match(
    unread(
      await serviceReading(c.root, 'alpha', async () => {
        throw new Error('invented: it does not run');
      }),
    ),
    /does not run/,
  );
  writeFileSync(join(work, 'src/a.mjs'), 'mine');
  run(work, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qam', 'not on main');
  assert.ok(unread(await read(work, new Date(Date.now() + 5000))), 'what it runs is not on main');
});

test('F-256-T12: a review finding without an outcome is a finding, by the harness’s own check', async (t) => {
  const c = clones();
  t.after(c.remove);
  const manifest = (outcome: unknown) =>
    JSON.stringify({ reviewed: '2030-01-05T10:00:00Z', findings: [{ id: 'A1', text: 'Invented', outcome }] });
  const tool = join(c.root, 'check-audits.mjs');
  // As the harness's own does: it reads a project's folder and names each finding nobody answered.
  writeFileSync(
    tool,
    `import { existsSync, readdirSync, readFileSync } from 'node:fs';
    export function findingOutcomes(root) {
      const problems = [];
      for (const name of readdirSync(root + '/docs/audits')) {
        for (const f of JSON.parse(readFileSync(root + '/docs/audits/' + name, 'utf8')).findings)
          if (!f.outcome) problems.push('docs/audits/' + name + ': ' + f.id + ': no outcome');
          else if (!existsSync(root + '/docs/work/tasks/' + f.outcome.ref + '.json')) problems.push('docs/audits/' + name + ': ' + f.id + ': ref does not exist');
      }
      return { problems };
    }`,
  );
  const audit = 'docs/audits/2030-01-05-full.audit.json';
  c.write('alpha', { [audit]: manifest(undefined), 'tools/check-audits.mjs': 'export function auditStatus() {}' });
  assert.match(unread(await outcomeReading(c.root, 'alpha', tool)), /not readable yet/);
  c.write('alpha', { 'tools/check-audits.mjs': 'export function findingOutcomes() {}' });
  const [f, ...more] = found(await outcomeReading(c.root, 'alpha', tool));
  assert.equal(more.length, 0);
  assert.match(f!.what, /2030-01-05-full.*A1.*no outcome/);
  assert.equal(f!.since, '2030-01-05T00:00:00.000Z');
  c.write('alpha', { [audit]: manifest({ by: 'step', ref: 'B-001-T01' }) });
  assert.match(found(await outcomeReading(c.root, 'alpha', tool))[0]!.what, /does not exist/);
  c.write('alpha', { 'docs/work/tasks/B-001-T01.json': '{}' });
  assert.deepEqual(found(await outcomeReading(c.root, 'alpha', tool)), []);
  writeFileSync(join(c.root, 'old.mjs'), 'export const other = 1;');
  assert.match(unread(await outcomeReading(c.root, 'alpha', join(c.root, 'old.mjs'))), /not readable yet/);
  c.write('alpha', { [audit]: 'not json' });
  assert.ok(unread(await outcomeReading(c.root, 'alpha', tool)));
  assert.ok(unread(await outcomeReading(c.root, 'beta', tool)));
});

test('F-256-T12: a project the live index leaves out is still named, and unread', async (t) => {
  const c = clones();
  t.after(c.remove);
  const readers = keeperReaders({
    index: {
      liveIndexHealth: async () => ({ state: 'ready', projects: [] }),
      liveIndexGaps: async () => ({ state: 'ready', gaps: [], notServed: [] }),
    },
    folders: () => [],
    known: () => ['alpha'],
    clones: c.root,
    gh: async () => '[]',
  });
  assert.deepEqual(await readers.projects(), { projects: ['alpha'], complete: true });
  const read = await readers.look('alpha', { night: false });
  for (const kind of ['main-ci', 'copied-files', 'waits-on-done', 'finding-outcomes'] as const)
    assert.match(unread(read[kind]), /does not know this project/);
});

test('F-256-T78: the keeper reads a late look from the step graph, and a project the graph does not hold is not read', async (t) => {
  const c = clones();
  t.after(c.remove);
  const at = '2030-03-10T12:00:00Z';
  const alpha = { repo: 'alpha', harnessVersion: '3.1.0', lastAudit: null, reviews: [], readAt: at };
  let unknown: { repo: string; reason: string }[] = [];
  const late = { id: 'alpha:B-001-T01', repo: 'alpha', kind: 'step', state: 'available', status: 'implemented' };
  const nodes = [
    {
      ...late,
      title: 'An invented step',
      implementedOn: '2030-03-01',
      block: null,
      claim: null,
      prs: [],
      dependsOn: [],
    },
  ];
  const graph = { nodes, edges: [], problems: [] } as unknown as WorkGraphData;
  const readers = keeperReaders({
    index: {
      liveIndexHealth: async () => ({ state: 'ready', projects: [alpha] }) as never,
      liveIndexGaps: async () => ({ state: 'ready', gaps: [], notServed: [] }),
      liveIndexGraph: async () => ({ state: 'ready', screen: 'http://127.0.0.1/', snapshot: at, unknown, graph }),
    },
    folders: () => [],
    known: () => ['alpha'],
    clones: c.root,
    gh: async () => '[]',
    now: () => new Date(at),
  });
  const look = async () => {
    await readers.projects();
    return (await readers.look('alpha', { night: false }))['late-looks'];
  };
  const [first, ...others] = found(await look());
  assert.equal(first?.subject, 'alpha:B-001-T01');
  assert.match(first.what, /"An invented step"/);
  assert.deepEqual(others, []);
  unknown = [{ repo: 'alpha', reason: 'invented' }];
  assert.ok(unread(await look()));
});
