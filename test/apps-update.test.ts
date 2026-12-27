// F-265-T07: Update and Put back of a registered app, by docs/decisions/app-contract.md ("Update"). launchd is the fake
// of test/fixtures/fake-mac.ts; files, copies and deletions are real, in a scratch home. A kill is a job that never goes
// on after a step, whose process number then belongs to another start.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { AppRow } from '../src/app-row.ts';
import { appsApi } from '../src/apps-api.ts';
import { runApps, type AppsTerminal } from '../src/apps-cli.ts';
import { processStart } from '../src/apps-lock.ts';
import { parseAgentFile } from '../src/apps-plist.ts';
import { macProbes, type Probes } from '../src/apps-state.ts';
import { jobPlist, readRecord, updateFile, writeRecord } from '../src/apps-update-record.ts';
import { UpdateJob, runBuild, type BuildRequest, type UpdateTools } from '../src/apps-update.ts';
import { readApps, writeApps, type MacApp } from '../src/apps.ts';
import { PID, mac as fakeMac, posix, type Mac } from './fixtures/fake-mac.ts';

const NEWER = '89abcdef0123456789abcdef0123456789abcdef';
const THIRD = 'fedcba98fedcba98fedcba98fedcba98fedcba98';
const HERE = join(import.meta.dirname, 'fixtures/stand-in-app');

type Runs = 'on-demand' | 'always';
/** A Mac with the stand-in, its data, and a newer commit in its checkout. `data: elsewhere` has no folder of its own. */
function mac(t: TestContext, runs: Runs = 'on-demand', data: 'own' | 'elsewhere' = 'own'): Mac & { base: string } {
  const m = fakeMac(t, runs, 4390, { build: 'build.mjs', data }) as Mac & { base: string };
  m.newest = NEWER;
  m.base = join(m.place.userHome, '.standin');
  if (data === 'own') {
    mkdirSync(join(m.base, 'data/photos'), { recursive: true });
    writeFileSync(join(m.base, 'data/places.json'), 'old');
    writeFileSync(join(m.base, 'data/photos/a.jpg'), 'picture');
    // Every version makes a data folder it does not find; the new one changes the data as soon as it runs.
    m.onRun = (program) => {
      mkdirSync(join(m.base, 'data'), { recursive: true });
      if (program.includes(NEWER)) writeFileSync(join(m.base, 'data/places.json'), 'new');
    };
  }
  return m;
}
/** The stand-in's own build, without a process. */
const build =
  (change: Record<string, unknown> = {}) =>
  async ({ args: [file, folder, commit] }: BuildRequest) => {
    const old = JSON.parse(readFileSync(join(file!, '../app.json'), 'utf8')) as Record<string, unknown>;
    const app = { ...old, version: '1.3.0', source: { ...(old.source as object), commit }, ...change };
    for (const name of ['server.mjs', 'build.mjs']) writeFileSync(join(folder!, name), readFileSync(join(HERE, name)));
    writeFileSync(join(folder!, 'app.json'), JSON.stringify(app));
    return true;
  };
const job = (m: Mac, tools: Partial<UpdateTools> = {}) =>
  new UpdateJob(m.place, { probes: m.probes, pause: async (ms) => m.pass(ms / 60_000), build: build(), ...tools });

let births = 0;
/** Runs the job until `step` is done, and ends it there as a kill would. False: it never came to that step. */
async function killAt(m: Mac, step: string, what: 'update' | 'back' = 'update'): Promise<boolean> {
  const killed = await new Promise<boolean>((done) => {
    const between = (at: string) => (at === step ? (done(true), new Promise<void>(() => {})) : Promise.resolve());
    void job(m, { between })
      .run('standin', what)
      .then(() => done(false));
  });
  // Whoever asks from now on is another process.
  if (killed) m.processes.set(process.pid, `Tue Dec 22 11:00:${String(births++ % 60).padStart(2, '0')} 2026`);
  return killed;
}
const entry = (m: Mac) => readApps(m.place.home).get('standin') as MacApp;
const shown = async (m: Mac): Promise<AppRow> => (await m.runner.rows('darwin')).apps[0]!;
const saved = (m: { base: string }) => readFileSync(join(m.base, 'data/places.json'), 'utf8');
const made = (m: Mac) =>
  (JSON.parse(readFileSync(updateFile(m.place.home, 'standin', 'made.json'), 'utf8')) as { made: string[] }).made;
const start = async (m: Mac) => {
  await m.runner.start('standin');
  await m.runner.settled();
  assert.equal((await shown(m)).state, 'running');
};
const all = (m: { base: string }) =>
  readdirSync(m.base, { recursive: true, encoding: 'utf8' })
    .filter((f) => !f.startsWith('logs'))
    .sort();
/** The Mac starts again and somebody logs in: macOS starts an always-on app whose launchd file is there. */
function login(m: Mac, runs: Runs) {
  m.loaded = null;
  if (runs !== 'always' || !existsSync(m.agent)) return;
  const args = parseAgentFile(readFileSync(m.agent, 'utf8')).ProgramArguments as string[];
  m.loaded = { path: m.agent, args, pid: PID };
  m.onRun?.(args[1]!);
}
/** The old version, its launchd text, its folders in apps.json and its data are what they were. */
function assertOld(m: Mac & { base: string }, agent: string, where: string) {
  assert.equal(readFileSync(m.agent, 'utf8'), agent, `${where}: launchd file`);
  assert.deepEqual([entry(m).current, entry(m).previous], ['app', undefined], `${where}: apps.json`);
  assert.equal(saved(m), 'old', `${where}: data`);
  assert.equal(readFileSync(join(m.base, 'data/photos/a.jpg'), 'utf8'), 'picture', where);
}

test(
  'F-265-T07: Update puts the new version beside the old one and changes only the launchd file',
  posix,
  async (t) => {
    for (const runs of ['on-demand', 'always'] as const) {
      const m = mac(t, runs);
      await start(m);
      const before = readFileSync(m.agent, 'utf8');
      const row = await shown(m);
      assert.deepEqual([row.buttons, row.version], [['open', 'stop', 'update'], '1.2.0']);
      await job(m).run('standin', 'update');
      const now = await shown(m);
      assert.deepEqual([now.state, now.version, now.update, now.failed], ['running', '1.3.0', undefined, undefined]);
      assert.deepEqual([entry(m).current, entry(m).previous], [`versions/${NEWER}`, 'app']);
      assert.equal(readFileSync(m.agent, 'utf8'), before.replace('/.standin/app/', `/.standin/versions/${NEWER}/`));
      assert.ok(existsSync(join(m.base, 'app/app.json')), 'the version before stays');
      const [snapshot] = readdirSync(join(m.base, 'snapshots'));
      assert.equal(readFileSync(join(m.base, 'snapshots', snapshot!, 'places.json'), 'utf8'), 'old');
      assert.equal(saved(m), 'new');
      assert.deepEqual(made(m).sort(), [`snapshots/${snapshot}`, `versions/${NEWER}`]);
      assert.match(m.log().at(-1)!, /^apps: standin updated by a tap: from 1\.2\.0 in app to versions\/89abcdef/);
    }
  },
);

test('F-265-T07: an app that was off is off again', posix, async (t) => {
  const m = mac(t);
  await job(m).run('standin', 'update');
  assert.deepEqual([(await shown(m)).state, entry(m).current, m.loaded], ['off', `versions/${NEWER}`, null]);
});

test('F-265-T07: data elsewhere is neither copied nor put back', posix, async (t) => {
  const m = mac(t, 'on-demand', 'elsewhere');
  m.broken = NEWER;
  await job(m).run('standin', 'update');
  assert.deepEqual([entry(m).current, readRecord(m.place.home, 'standin')?.failed?.why], ['app', 'try']);
  assert.ok(!existsSync(join(m.base, 'snapshots')) && !existsSync(join(m.base, 'data')));
});

test('F-265-T07: an app with something unsaved is not updated', posix, async (t) => {
  const m = mac(t);
  await start(m);
  const agent = readFileSync(m.agent, 'utf8');
  m.busy = true;
  await job(m).run('standin', 'update');
  assert.equal((await shown(m)).failed?.why, 'busy');
  assert.ok(!existsSync(join(m.base, 'versions')), 'nothing was built');
  // It begins to save while the new version is built: it is asked again before the stop.
  m.busy = false;
  await job(m, { build: async (r) => ((m.busy = true), build()(r)) }).run('standin', 'update');
  const row = await shown(m);
  assert.deepEqual([row.state, row.failed?.why], ['running', 'busy']);
  assertOld(m, agent, 'busy');
  assert.equal(m.changes.length, 1, 'it was never stopped');
});

test('F-265-T07: a kill before the switch changes nothing of the app', posix, async (t) => {
  for (const step of ['ask', 'build', 'made', 'built', 'stop', 'stopped', 'copy', 'copied']) {
    const m = mac(t);
    await start(m);
    const agent = readFileSync(m.agent, 'utf8');
    assert.ok(await killAt(m, step), step);
    const row = await shown(m);
    assertOld(m, agent, step);
    assert.equal(row.state, ['stopped', 'copy', 'copied'].includes(step) ? 'off' : 'running', step);
    assert.deepEqual([row.failed, row.buttons.includes('update')], [{ why: 'interrupted' }, true], step);
    // The next update clears what was half made.
    await job(m).run('standin', 'update');
    assert.equal(entry(m).current, `versions/${NEWER}`, step);
    assert.deepEqual(
      all(m).filter((f) => f.endsWith('.new')),
      [],
      step,
    );
  }
});

const BACK = [
  'back',
  'back: stopped',
  'back: no login',
  'back: aside',
  'made',
  'back: copied',
  'back: data',
  'back: file',
  'back: apps.json',
  'started',
  'done',
];
test(
  'F-265-T07: a kill from the switch on, then Put back, also when that is killed',
  { ...posix, timeout: 120_000 },
  async (t) => {
    for (const runs of ['on-demand', 'always'] as const)
      for (const step of ['switch', 'switched', 'try', 'started', 'apps.json'])
        for (const then of ['', ...BACK]) {
          const where = `${runs}, killed after ${step}${then && `, then after ${then}`}`;
          const m = mac(t, runs);
          await start(m);
          const agent = readFileSync(m.agent, 'utf8');
          assert.ok(await killAt(m, step), where);
          // The Mac starts again: nothing runs, and an always-on app that a login starts does not answer.
          m.broken = NEWER;
          if (runs === 'on-demand') m.loaded = null;
          const row = await shown(m);
          assert.deepEqual([row.state, row.buttons], ['unfinished', ['back']], where);
          assert.equal(row.back?.version, '1.2.0');
          assert.equal((await m.runner.start('standin')).status, 409, 'NERV starts nothing');
          let written = saved(m);
          if (then && (await killAt(m, then, 'back')) && then !== 'done') {
            assert.equal((await shown(m)).state, 'unfinished', where);
            // Such a login can be the new version's first run: what it saves then is its own too.
            if (runs === 'always' && existsSync(m.agent) && readFileSync(m.agent, 'utf8') !== agent) written = 'new';
            login(m, runs);
          }
          if (then !== 'done') await job(m).run('standin', 'back');
          const after = await shown(m);
          assertOld(m, agent, where);
          assert.deepEqual([after.state, after.version, after.failed], ['running', '1.2.0', undefined], where);
          // What the new version saved is put aside, once; after a kill before the launchd file changed it never ran.
          const aside = readdirSync(m.base).filter((f) => f.startsWith('data-set-aside-'));
          assert.equal(aside.length, step === 'switch' ? 0 : 1, where);
          if (aside[0]) assert.equal(readFileSync(join(m.base, aside[0], 'places.json'), 'utf8'), written, where);
          assert.ok(!existsSync(join(m.base, 'data.new')), where);
          await job(m).run('standin', 'back');
          assertOld(m, agent, `${where}, a second tap`);
        }
  },
);

test('F-265-T07: a login while a way back is half done never makes empty data count as put back', posix, async (t) => {
  const m = mac(t, 'always');
  await start(m);
  const agent = readFileSync(m.agent, 'utf8');
  await killAt(m, 'switch');
  await killAt(m, 'back: aside', 'back');
  login(m, 'always');
  await job(m).run('standin', 'back');
  assertOld(m, agent, 'after the login');
});

test('F-265-T07: what the old version saved when the new one never ran stays in place', posix, async (t) => {
  const m = mac(t, 'always');
  await start(m);
  await killAt(m, 'switch');
  login(m, 'always');
  writeFileSync(join(m.base, 'data/places.json'), 'saved since');
  await job(m).run('standin', 'back');
  assert.deepEqual([saved(m), (await shown(m)).version], ['saved since', '1.2.0']);
});

test('F-265-T07: a lock that cannot be read hides no app, and is logged once', posix, async (t) => {
  const m = mac(t);
  await start(m);
  await killAt(m, 'started');
  writeApps(
    m.place.home,
    readApps(m.place.home).set('maps', { kind: 'site', id: 'maps', name: 'Maps', address: 'https://example.org/' }),
  );
  const lock = join(m.place.home, 'app-locks/standin.json');
  rmSync(lock);
  mkdirSync(lock);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(
      (await m.runner.rows('darwin')).apps.map((a) => a.state),
      ['running', 'online'],
    );
  assert.equal(m.log().filter((l) => /cannot read the lock/.test(l)).length, 1);
});

test('F-265-T07: what the old version saved after a killed way back is not lost', posix, async (t) => {
  const m = mac(t);
  await start(m);
  await killAt(m, 'try');
  m.broken = NEWER;
  await killAt(m, 'started', 'back');
  writeFileSync(join(m.base, 'data/places.json'), 'saved later');
  await job(m).run('standin', 'back');
  assert.equal(saved(m), 'saved later');
});

test('F-265-T07: a new version found Running after a kill counts as updated', posix, async (t) => {
  for (const step of ['started', 'apps.json']) {
    const m = mac(t);
    await start(m);
    await killAt(m, step);
    const row = await shown(m);
    assert.deepEqual([row.state, row.version], ['running', '1.3.0'], step);
    assert.deepEqual([entry(m).current, entry(m).previous], [`versions/${NEWER}`, 'app']);
    assert.equal(readRecord(m.place.home, 'standin')?.phase, 'done');
    // Nobody looked before the idle stop: its own look counts too.
    const n = mac(t);
    await start(n);
    await killAt(n, step);
    await n.runner.stop('standin', { by: 'tap' });
    assert.deepEqual([(await shown(n)).state, entry(n).current], ['off', `versions/${NEWER}`]);
  }
});

test('F-265-T07: a new version that does not answer is taken back at once, and the card says so', posix, async (t) => {
  const m = mac(t);
  await start(m);
  const agent = readFileSync(m.agent, 'utf8');
  m.broken = NEWER;
  await job(m).run('standin', 'update');
  const row = await shown(m);
  assertOld(m, agent, 'after try');
  assert.deepEqual([row.state, row.version, row.failed?.why], ['running', '1.2.0', 'try']);
  assert.match(row.failed?.detail ?? '', /app\.log$/);
  // The same commit is built afresh, and may work this time.
  m.broken = undefined;
  await job(m).run('standin', 'update');
  assert.deepEqual([(await shown(m)).failed, entry(m).current], [undefined, `versions/${NEWER}`]);
});

test('F-265-T07: an app that does not stop is left as it is, and Put back stays', posix, async (t) => {
  const m = mac(t);
  await start(m);
  const agent = readFileSync(m.agent, 'utf8');
  m.stopTakes = Infinity;
  await job(m).run('standin', 'update');
  assert.equal((await shown(m)).failed?.why, 'stop');
  assertOld(m, agent, 'stop');
  m.stopTakes = 1;
  m.pass(1);
  m.loaded = null;
  await start(m);
  await killAt(m, 'started');
  m.broken = NEWER;
  m.stopTakes = Infinity;
  const before = all(m);
  await job(m).run('standin', 'back');
  const row = await shown(m);
  assert.deepEqual([row.state, row.buttons, row.failed?.why], ['unfinished', ['back'], 'stop']);
  assert.deepEqual([all(m), saved(m)], [before, 'new'], 'no data was touched');
});

test('F-265-T07: a new version that runs in another way is for the owner to register', posix, async (t) => {
  for (const change of [
    { name: 'Another' },
    { address: 'http://127.0.0.1:4391' },
    { source: { checkout: '/x', commit: NEWER } },
  ]) {
    const m = mac(t);
    const agent = readFileSync(m.agent, 'utf8');
    await job(m, { build: build(change) }).run('standin', 'update');
    assert.equal((await shown(m)).failed?.why, 'different', JSON.stringify(change));
    assertOld(m, agent, 'different');
  }
  const m = mac(t);
  await job(m, { build: build({ source: { checkout: '/invented/stand-in', commit: THIRD } }) }).run(
    'standin',
    'update',
  );
  assert.equal((await shown(m)).failed?.why, 'different', 'another commit than the one asked');
  await job(m, { build: async () => false }).run('standin', 'update');
  assert.deepEqual((await shown(m)).failed, { why: 'build', detail: updateFile(m.place.home, 'standin', 'log') });
});

test('F-265-T07: NERV takes over and deletes only what its list names', posix, async (t) => {
  const m = mac(t);
  await job(m).run('standin', 'update');
  const theirs = join(m.base, 'versions', THIRD);
  mkdirSync(theirs);
  writeFileSync(join(theirs, 'mine.txt'), 'the owner put this here');
  m.newest = THIRD;
  await job(m).run('standin', 'update');
  assert.deepEqual((await shown(m)).failed, { why: 'exists', detail: theirs });
  assert.ok(existsSync(join(theirs, 'mine.txt')));
  assert.ok(!made(m).includes(`versions/${THIRD}`));
  rmSync(theirs, { recursive: true });
  // The third version comes: the first install stays as long as it is the version before the current one.
  assert.ok(existsSync(join(m.base, 'app')));
  await job(m).run('standin', 'update');
  assert.deepEqual([entry(m).current, entry(m).previous], [`versions/${THIRD}`, `versions/${NEWER}`]);
  // The next one clears it, and what is on no list stays.
  writeFileSync(join(m.base, 'versions/notes.txt'), 'mine');
  mkdirSync(join(m.base, 'snapshots/by-hand'));
  m.newest = 'a'.repeat(40);
  await job(m).run('standin', 'update');
  assert.ok(!existsSync(join(m.base, 'app')));
  assert.ok(existsSync(join(m.base, 'versions/notes.txt')) && existsSync(join(m.base, 'snapshots/by-hand')));
  m.newest = 'b'.repeat(40);
  await job(m).run('standin', 'update');
  assert.ok(!existsSync(join(m.base, 'versions', NEWER)));
  m.newest = 'c'.repeat(40);
  await job(m).run('standin', 'update');
  assert.equal(readdirSync(join(m.base, 'snapshots')).filter((f) => f.startsWith('20')).length, 4, 'three and its own');
});

test('F-265-T07: a version folder without its own app.json is not deleted', posix, async (t) => {
  const m = mac(t);
  await job(m).run('standin', 'update');
  m.newest = THIRD;
  await job(m).run('standin', 'update');
  // Now `app` would go: it says it is another app.
  const file = join(m.base, 'app/app.json');
  writeFileSync(file, readFileSync(file, 'utf8').replace('"standin"', '"other"'));
  const second = join(m.base, 'versions', NEWER);
  m.newest = 'a'.repeat(40);
  await job(m).run('standin', 'update');
  writeFileSync(join(second, 'app.json'), '{}');
  m.newest = 'b'.repeat(40);
  await job(m).run('standin', 'update');
  assert.ok(existsSync(file) && existsSync(second));
  assert.equal(entry(m).current, `versions/${m.newest}`);
});

test('F-265-T07: a list that is missing or cannot be read deletes and updates nothing', posix, async (t) => {
  const m = mac(t);
  await job(m).run('standin', 'update');
  m.newest = THIRD;
  const list = updateFile(m.place.home, 'standin', 'made.json');
  const before = all(m);
  for (const text of ['{', '{"made":["../../x"]}', '{"made":["data"]}', undefined]) {
    if (text === undefined) rmSync(list);
    else writeFileSync(list, text);
    await job(m).run('standin', 'update');
    assert.deepEqual((await shown(m)).failed, { why: 'list', detail: list }, text);
    assert.deepEqual(all(m), before);
    assert.equal(existsSync(list) ? readFileSync(list, 'utf8') : undefined, text, 'it is not replaced');
  }
});

test('F-265-T07: a record that cannot be read changes nothing and hides no other app', posix, async (t) => {
  const m = mac(t);
  await start(m);
  await killAt(m, 'switched');
  m.broken = NEWER;
  const record = updateFile(m.place.home, 'standin', 'json');
  const text = readFileSync(record, 'utf8');
  writeApps(
    m.place.home,
    readApps(m.place.home).set('maps', { kind: 'site', id: 'maps', name: 'Maps', address: 'https://example.org/' }),
  );
  const before = all(m);
  for (const bad of [
    '{',
    text.replace('"snapshots/', '"snapshots/../'),
    text.replace('"from": "app"', '"from": "../x"'),
  ]) {
    writeFileSync(record, bad);
    await job(m).run('standin', 'back');
    await job(m).run('standin', 'update');
    const { apps } = await m.runner.rows('darwin');
    assert.deepEqual([apps[0]!.buttons, apps[1]!.state], [[], 'online']);
    assert.match(apps[0]!.why ?? '', /cannot read the record/);
    assert.deepEqual([all(m), readFileSync(record, 'utf8')], [before, bad]);
  }
  rmSync(record);
  await job(m).run('standin', 'back');
  assert.deepEqual(all(m), before, 'without a record there is no way back');
});

test('F-265-T07: Put back never overwrites a launchd file that somebody else changed', posix, async (t) => {
  const m = mac(t);
  await start(m);
  await killAt(m, 'try');
  m.broken = NEWER;
  const other = readFileSync(m.agent, 'utf8').replace(
    '</dict></plist>',
    '<key>Umask</key><integer>18</integer></dict></plist>',
  );
  writeFileSync(m.agent, other);
  await job(m).run('standin', 'back');
  const row = await shown(m);
  assert.deepEqual([row.state, row.failed?.why], ['unfinished', 'changed']);
  assert.deepEqual([readFileSync(m.agent, 'utf8'), saved(m)], [other, 'old']);
});

test('F-265-T07: a copy that takes too long or fails leaves the old version running', posix, async (t) => {
  for (const [copy, detail] of [
    [() => new Promise<void>(() => {}), /too long/],
    [() => Promise.reject(Error('disk full')), /disk full/],
  ] as const) {
    const m = mac(t);
    await start(m);
    const agent = readFileSync(m.agent, 'utf8');
    await job(m, { copy, limits: { build: 1000, copy: 20 } }).run('standin', 'update');
    const row = await shown(m);
    assert.deepEqual([row.state, row.failed?.why], ['running', 'copy']);
    assert.match(row.failed?.detail ?? '', detail);
    assertOld(m, agent, 'copy');
  }
});

test(
  'F-265-T07: the build runs alone, with three variables, and ends at its limit',
  { ...posix, timeout: 60_000 },
  async (t) => {
    const m = mac(t);
    // The stand-in's own build file, as a real process.
    await job(m, { build: runBuild }).run('standin', 'update');
    assert.equal(entry(m).current, `versions/${NEWER}`);
    // Under test coverage Node hands its own variable to every child, whatever the environment given.
    const names = readFileSync(updateFile(m.place.home, 'standin', 'log'), 'utf8')
      .trim()
      .split(',');
    assert.equal(names.filter((n) => n !== 'NODE_V8_COVERAGE').join(), 'HOME,LANG,PATH');
    // One that hangs, with a child of its own: both end.
    const file = join(m.place.userHome, 'slow.mjs');
    const pid = join(m.place.userHome, 'pid');
    writeFileSync(
      file,
      `import{spawn}from'node:child_process';import{writeFileSync}from'node:fs';
     const c=spawn(process.execPath,['-e','setInterval(()=>{},1000)']);writeFileSync(${JSON.stringify(pid)},String(c.pid));setInterval(()=>{},1000);`,
    );
    const log = join(m.place.userHome, 'slow.log');
    assert.equal(await runBuild({ args: [file], cwd: m.base, env: { PATH: '/usr/bin' }, log, limit: 3000 }), false);
    const child = Number(readFileSync(pid, 'utf8'));
    for (
      let i = 0;
      i < 50 &&
      spawnSync('/bin/ps', ['-p', String(child), '-o', 'stat='])
        .stdout.toString()
        .trim()
        .replace(/^Z.*/, '');
      i++
    )
      await new Promise((done) => setTimeout(done, 100));
    assert.equal(
      spawnSync('/bin/ps', ['-p', String(child), '-o', 'stat='])
        .stdout.toString()
        .trim()
        .replace(/^Z.*/, ''),
      '',
    );
  },
);

test(
  'F-265-T07: the tap starts a launchd job of its own, once, and answers when it holds the app',
  posix,
  async (t) => {
    const m = mac(t);
    const api = appsApi(m.runner, 'darwin');
    const post = async (path: string, body = '{}') => {
      const req = Object.assign([body][Symbol.iterator](), { method: 'POST' });
      return (await api(req as never, new URL('http://x/api/apps/' + path))) as {
        status: number;
        body: { app?: AppRow; error?: string };
      };
    };
    assert.equal((await post('standin/back')).status, 409, 'nothing to put back');
    assert.equal((await post('standin/update', '{"anyway":true}')).status, 400);
    assert.equal((await post('clay/update')).status, 404);
    const jobs: string[] = [];
    let ended: Promise<void> | undefined;
    m.onJob = (domain, file) => {
      jobs.push(domain);
      const { ProgramArguments: args, Label } = parseAgentFile(readFileSync(file, 'utf8'));
      assert.equal(Label, 'io.nerv.app-update.standin');
      assert.deepEqual((args as string[]).slice(-4), ['apps', 'update-job', 'standin', 'update']);
      ended = job(m).run('standin', 'update');
    };
    const both = await Promise.all([post('standin/update'), post('standin/update')]);
    assert.deepEqual(both.map((a) => a.status).sort(), [202, 409]);
    await ended;
    assert.deepEqual([jobs, entry(m).current], [[`gui/${m.place.uid}`], `versions/${NEWER}`]);
    // A job that never begins is said, not waited for.
    m.newest = THIRD;
    m.onJob = undefined;
    const late = await post('standin/update');
    assert.deepEqual([late.status, jobs.length], [502, 1]);
    assert.match(late.body.error ?? '', /may still start/, 'a busy Mac can be slow');
    // While one runs, nothing else touches the app.
    await start(m);
    let go = () => {};
    const running = job(m, { build: (r) => new Promise<void>((done) => (go = done)).then(() => build()(r)) }).run(
      'standin',
      'update',
    );
    for (let i = 0; i < 100 && readRecord(m.place.home, 'standin')?.phase !== 'build'; i++)
      await new Promise((done) => setTimeout(done, 10));
    assert.deepEqual([(await shown(m)).state, (await shown(m)).buttons], ['updating', []]);
    for (const what of ['start', 'stop', 'update', 'back'])
      assert.equal((await post(`standin/${what}`)).status, 409, what);
    await new Promise((done) => setTimeout(done, 50));
    go();
    await running;
    assert.equal(entry(m).current, `versions/${THIRD}`);
  },
);

test('F-265-T07: the job’s launchd file is plain, and its command is for launchd only', posix, async (t) => {
  const m = mac(t);
  const file = parseAgentFile(jobPlist(m.place.home, 'standin', 'back'));
  assert.deepEqual(
    [file.RunAtLoad, file.KeepAlive, file.EnvironmentVariables],
    [true, undefined, { NERV_HOME: m.place.home }],
  );
  assert.throws(() => jobPlist(m.place.home, '../x', 'back'));
  const cli = join(import.meta.dirname, '../src/cli.ts');
  const run = spawnSync(process.execPath, [cli, 'apps', 'update-job', 'standin', 'update'], {
    env: { ...process.env, NERV_HOME: m.place.home, XPC_SERVICE_NAME: '0' },
    encoding: 'utf8',
  });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /from its card/);
});

test('F-265-T07: a data folder that is a link is not followed', posix, async (t) => {
  const m = mac(t);
  await start(m);
  renameSync(join(m.base, 'data'), join(m.place.userHome, 'elsewhere'));
  symlinkSync(join(m.place.userHome, 'elsewhere'), join(m.base, 'data'));
  await job(m).run('standin', 'update');
  assert.deepEqual([entry(m).current, (await shown(m)).state], ['app', 'running']);
  assert.match((await shown(m)).failed?.detail ?? '', /is a link/);
});

/** `nerv apps add standin` typed in a terminal, with the id as its yes. */
const terminal = (m: Mac): AppsTerminal => ({
  interactive: true,
  platform: 'darwin',
  print: () => {},
  ask: async () => 'standin',
  place: m.place,
  nervPorts: () => [],
  probes: m.probes,
});
const add = (m: Mac) => runApps(['add', 'standin'], terminal(m));

test('F-265-T07: registering again never closes a way back that is not done', posix, async (t) => {
  for (const runs of ['on-demand', 'always'] as const) {
    const m = mac(t, runs);
    await start(m);
    await killAt(m, 'try');
    m.broken = NEWER;
    m.loaded = null;
    await job(m, { copy: () => Promise.reject(Error('disk full')) }).run('standin', 'back');
    assert.ok(!existsSync(join(m.base, 'data')), 'its data is still aside');
    const before = readApps(m.place.home);
    await assert.rejects(add(m), (e: Error) => {
      assert.match(e.message, /tap Put back/);
      // An always-on app has no launchd file now, and its old text is only in the record.
      for (const part of ['snapshots/', 'data-set-aside-', 'app-updates/standin.json', 'installer', 'keep'])
        assert.ok(e.message.includes(part));
      return true;
    });
    await assert.rejects(runApps(['remove', 'standin'], terminal(m)), /tap Put back/);
    assert.deepEqual([(await shown(m)).buttons, readApps(m.place.home)], [['back'], before]);
    await job(m).run('standin', 'back');
    assert.equal(saved(m), 'old');
  }
});

test('F-265-T07: an app whose data is elsewhere can be registered again halfway back', posix, async (t) => {
  const m = mac(t, 'on-demand', 'elsewhere');
  await killAt(m, 'try');
  m.broken = NEWER;
  m.loaded = null;
  await killAt(m, 'back', 'back');
  const other = readFileSync(m.agent, 'utf8').replace(
    '</dict></plist>',
    '<key>Umask</key><integer>18</integer></dict></plist>',
  );
  writeFileSync(m.agent, other);
  await job(m).run('standin', 'back');
  assert.equal((await shown(m)).failed?.why, 'changed', 'Put back cannot end it');
  await add(m);
  assert.deepEqual([(await shown(m)).state, entry(m).current], ['off', `versions/${NEWER}`]);
});

test('F-265-T07: the way out names no snapshot of data that was not there', posix, async (t) => {
  const m = mac(t);
  rmSync(join(m.base, 'data'), { recursive: true });
  await killAt(m, 'try');
  m.broken = NEWER;
  m.loaded = null;
  await killAt(m, 'back', 'back');
  await assert.rejects(add(m), (e: Error) => /data-set-aside-/.test(e.message) && !/snapshots/.test(e.message));
});

test('F-265-T07: registering again ends an update that stopped before its way back', posix, async (t) => {
  const m = mac(t);
  await killAt(m, 'try');
  m.broken = NEWER;
  await add(m);
  const row = await shown(m);
  assert.deepEqual([row.state, entry(m).current], ['off', `versions/${NEWER}`]);
});

test('F-265-T07: a record that cannot be read registers nothing, and the way out is said', posix, async (t) => {
  const m = mac(t);
  await job(m).run('standin', 'update');
  const record = updateFile(m.place.home, 'standin', 'json');
  writeFileSync(record, '{');
  const list = join(m.place.home, 'apps.json');
  const before = readFileSync(list, 'utf8');
  await assert.rejects(add(m), (e: Error) => e.message.includes(record) && /move .* away/.test(e.message));
  await assert.rejects(runApps(['remove', 'standin'], terminal(m)), (e: Error) => e.message.includes(record));
  assert.equal(readFileSync(list, 'utf8'), before);
  renameSync(record, `${record}.old`);
  await add(m);
  assert.deepEqual((await shown(m)).buttons, ['open']);
});

test(
  'F-265-T07: two processes that change apps.json at once keep both changes',
  { ...posix, timeout: 60_000 },
  async (t) => {
    const m = mac(t);
    const { app, ...rest } = entry(m);
    const second = { ...rest, id: 'clay', app: { ...app, id: 'clay', address: 'http://127.0.0.1:4310' } };
    writeApps(m.place.home, readApps(m.place.home).set('clay', second));
    // Each sets its own app's minutes, again and again, and looks whether its last change is still there.
    const code = `
    import { runApps } from ${JSON.stringify(join(import.meta.dirname, '../src/apps-cli.ts'))};
    import { readApps } from ${JSON.stringify(join(import.meta.dirname, '../src/apps.ts'))};
    const [id, place] = [process.argv[1], ${JSON.stringify(m.place)}];
    const io = { place, print: () => {}, probes: { now: Date.now, run: async () => ({ status: 1, out: '' }) } };
    let lost = 0;
    for (let i = 0; i < 300; i++) {
      const last = readApps(place.home).get(id).idleMinutes;
      if (i && last !== 3 + ((i - 1) % 100)) lost++;
      await runApps(['idle', id, String(3 + (i % 100))], io);
    }
    console.log(lost);`;
    const run = (id: string) =>
      new Promise<string>((done) => {
        const child = spawn(process.execPath, ['--input-type=module', '-e', code, id], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        for (const s of [child.stdout, child.stderr]) s.on('data', (d) => (out += String(d)));
        child.once('close', () => done(out.trim()));
      });
    assert.deepEqual(await Promise.all([run('standin'), run('clay')]), ['0', '0']);
  },
);

const alive = (pid: number): boolean => {
  if (pid <= 1) return false;
  const stat = spawnSync('/bin/ps', ['-p', String(pid), '-o', 'stat='])
    .stdout.toString()
    .trim();
  return Boolean(stat && !stat.startsWith('Z'));
};

const realPs = (m: Mac): Probes => ({
  ...m.probes,
  run: (program, args, env) =>
    program === '/bin/ps' ? macProbes.run(program, args, env) : m.probes.run(program, args, env),
});

const killGroup = (pid: number | undefined): void => {
  if (!pid || pid <= 1) return;
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // already gone
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // already gone
  }
};

test(
  'F-265-T14: a build and its child left by a killed update job end before the next update makes its folder',
  { ...posix, timeout: 60_000 },
  async (t) => {
    const m = mac(t);
    const hang = join(m.place.userHome, 'hang');
    const pids = join(m.place.userHome, 'pids');
    writeFileSync(hang, '');
    // While `hang` exists the build spawns a child and waits; without it, it builds the new version.
    writeFileSync(
      join(m.base, 'app/build.mjs'),
      `import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [folder, commit] = process.argv.slice(2);
if (existsSync(${JSON.stringify(hang)})) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(${JSON.stringify(pids + '.tmp')}, process.pid + ',' + child.pid);
  renameSync(${JSON.stringify(pids + '.tmp')}, ${JSON.stringify(pids)});
  setInterval(() => {}, 1000);
} else {
  const own = (name) => new URL(name, import.meta.url);
  for (const name of ['server.mjs', 'build.mjs']) copyFileSync(own(name), join(folder, name));
  const app = JSON.parse(readFileSync(own('app.json'), 'utf8'));
  app.version = '1.3.0';
  app.source.commit = commit;
  writeFileSync(join(folder, 'app.json'), JSON.stringify(app, null, 2));
}`,
    );
    const jobCode = `
import { UpdateJob } from ${JSON.stringify(join(import.meta.dirname, '../src/apps-update.ts'))};
import { macProbes } from ${JSON.stringify(join(import.meta.dirname, '../src/apps-state.ts'))};
const place = ${JSON.stringify(m.place)};
const probes = {
  now: Date.now,
  connects: async () => false,
  health: async () => null,
  run: async (program, args, env) => {
    if (program === '/bin/ps') return macProbes.run(program, args, env);
    if (program === '/usr/bin/git') {
      if (args.includes('rev-parse')) return { status: 0, out: ${JSON.stringify(NEWER + '\n')} };
      return { status: 0, out: args.includes('log') ? 'refs/remotes/origin/main@{1798031100}\\n' : '' };
    }
    if (program === '/usr/sbin/lsof') return { status: 0, out: '' };
    return { status: 113, out: '' };
  },
};
await new UpdateJob(place, { probes }).run('standin', 'update');`;
    const jobChild = spawn(process.execPath, ['--input-type=module', '-e', jobCode], { stdio: 'ignore' });
    let buildPid = 0;
    let childPid = 0;
    try {
      for (let i = 0; i < 200 && !existsSync(pids); i++) await new Promise((done) => setTimeout(done, 50));
      assert.ok(existsSync(pids), 'the stand-in build started');
      [buildPid, childPid] = readFileSync(pids, 'utf8').split(',').map(Number) as [number, number];
      assert.ok(buildPid > 1 && childPid > 1, 'both build and child have process numbers');
      for (let i = 0; i < 100 && !readRecord(m.place.home, 'standin')?.build; i++)
        await new Promise((done) => setTimeout(done, 20));
      jobChild.kill('SIGKILL');
      await once(jobChild, 'exit');
      assert.ok(alive(buildPid) && alive(childPid), 'killing the job alone leaves both running');
      const recorded = readRecord(m.place.home, 'standin')?.build;

      rmSync(hang);
      let aliveAtBuild: [boolean, boolean] | undefined;
      await job(m, {
        probes: realPs(m),
        build: runBuild,
        between: async (step) => {
          if (step === 'build') aliveAtBuild = [alive(buildPid), alive(childPid)];
        },
      }).run('standin', 'update');
      assert.deepEqual(aliveAtBuild, [false, false], 'both ended before the next update made its folder');
      assert.equal(recorded?.pid, buildPid);
      assert.ok(recorded?.started);
      assert.equal(entry(m).current, `versions/${NEWER}`);
      assert.equal(readRecord(m.place.home, 'standin')?.build, undefined);
    } finally {
      try {
        jobChild.kill('SIGKILL');
      } catch {
        // already gone
      }
      if (!buildPid && existsSync(pids)) {
        const [b = 0, c = 0] = readFileSync(pids, 'utf8').split(',').map(Number);
        buildPid = b;
        childPid = c;
      }
      killGroup(buildPid);
      killGroup(childPid);
    }
  },
);

test(
  'F-265-T14: a process whose start time differs or cannot be read is never ended',
  { ...posix, timeout: 60_000 },
  async (t) => {
    const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
    });
    const pid = bystander.pid!;
    try {
      const started = await processStart(macProbes, pid);
      assert.ok(started, 'the bystander has a start time');

      // Same process number, different start time: another program has it now.
      const reused = mac(t);
      assert.ok(await killAt(reused, 'build'));
      const r1 = readRecord(reused.place.home, 'standin')!;
      writeRecord(reused.place.home, { ...r1, build: { pid, started: 'Mon Jan 1 00:00:00 2020' } });
      await job(reused, { probes: realPs(reused) }).run('standin', 'update');
      assert.ok(alive(pid), 'a reused process number is not ended');
      assert.equal(entry(reused).current, `versions/${NEWER}`);
      assert.equal(readRecord(reused.place.home, 'standin')?.build, undefined);

      // Start time cannot be read (ps fails or throws): end nothing even when the stored time matches.
      for (const mode of ['empty', 'throw'] as const) {
        const unreadable = mac(t);
        assert.ok(await killAt(unreadable, 'build'));
        const r2 = readRecord(unreadable.place.home, 'standin')!;
        writeRecord(unreadable.place.home, { ...r2, build: { pid, started } });
        const base = realPs(unreadable);
        const probes: Probes = {
          ...base,
          run: async (program, args, env) => {
            if (program === '/bin/ps' && Number(args.at(-1)) === pid) {
              if (mode === 'throw') throw new Error('ps failed');
              return { status: 1, out: '' };
            }
            return base.run(program, args, env);
          },
        };
        await job(unreadable, { probes }).run('standin', 'update');
        assert.ok(alive(pid), `not ended when ps ${mode}`);
        assert.equal(entry(unreadable).current, `versions/${NEWER}`);
      }
    } finally {
      killGroup(pid);
    }
  },
);

test(
  'F-265-T14: a failed build clears its process entry, and a bad build entry in the record is refused',
  { ...posix, timeout: 60_000 },
  async (t) => {
    const m = mac(t);
    writeFileSync(join(m.base, 'app/build.mjs'), 'setTimeout(() => process.exit(1), 150);');
    await job(m, { probes: realPs(m), build: runBuild }).run('standin', 'update');
    const after = readRecord(m.place.home, 'standin');
    assert.equal(after?.failed?.why, 'build');
    assert.equal(after?.build, undefined);

    const record = updateFile(m.place.home, 'standin', 'json');
    for (const bad of [
      null,
      { pid: 0, started: 'Tue Dec 22 10:00:00 2026' },
      { pid: 1, started: 'Tue Dec 22 10:00:00 2026' },
      { pid: -5, started: 'Tue Dec 22 10:00:00 2026' },
      { pid: 1.5, started: 'Tue Dec 22 10:00:00 2026' },
      { pid: 4242, started: '' },
      { pid: 4242, started: '   ' },
    ]) {
      writeFileSync(record, JSON.stringify({ ...after, build: bad }));
      assert.throws(() => readRecord(m.place.home, 'standin'), /cannot read the record/, JSON.stringify(bad));
    }
  },
);
