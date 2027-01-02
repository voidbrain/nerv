// F-256-T18: the updater, on invented apps and services and a fake clock. No update is real here: each unit writes down
// what it was asked. What it may start, what makes it wait, what it looks at afterwards and when it goes back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppRow } from '../src/app-row.ts';
import { gitCommandEnv } from '../src/coding-job.ts';
import { inItalian } from '../src/notice-italian.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import { newestPassed } from '../src/update-green.ts';
import { defaultAutoUpdatePolicy, type AutoUpdatePolicy } from '../src/update-policy.ts';
import { Updater, withTarget, type Before, type Unit } from '../src/updater-role.ts';
import { nervUnit } from '../src/updater-start.ts';
import * as units from '../src/updater-units.ts';
import { appHold, coordinatorUnit, lookAfter, mainReader, readBefore } from '../src/updater-units.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
/** 10 March 2030, by night: outside the hours in which nothing is updated (8 to 23). */
const at = (time: string, day = 10) => new Date(`2030-03-${String(day).padStart(2, '0')}T${time}:00Z`);
const NIGHT = '01:45';
const ALLOWED: AutoUpdatePolicy = { enabled: true, channels: ['main'], targets: ['service:oven'] };
const BEFORE: Before = { steps: { alpha: 3, beta: 0 }, moving: 1, idle: 0 };

function setup(policy: AutoUpdatePolicy = ALLOWED) {
  const store = new Store(':memory:');
  const now = {
    runs: A,
    since: at('00:00', 7).toISOString() as string | null,
    hold: null as string | null,
    wrong: [] as string[],
    policy,
    broken: false,
  };
  const before: Before = { ...BEFORE };
  const asked: string[] = [];
  const notices: string[] = [];
  const unit: Unit = {
    id: 'oven',
    name: 'Oven',
    target: 'service:oven',
    running: async () => now.runs,
    newest: async (running) => ({ commit: B, since: running === B ? null : now.since }),
    hold: async () => now.hold,
    async update(to) {
      asked.push(`update ${to[0]}`);
      if (now.broken) throw new Error('invented');
    },
    async back(to) {
      asked.push(`back ${to[0]}`);
      now.runs = to;
    },
  };
  const updater = new Updater(store.db, {
    units: async () => [unit],
    now: async () => before,
    look: async (kept) => {
      assert.deepEqual(kept, before);
      return now.wrong;
    },
    lacking: async () => ({ every: null, works: false }),
    policy: () => now.policy,
    timeZone: () => 'UTC',
    notify: (message, level) => void notices.push(`${level}: ${message}`),
  });
  const round = async (time: string, day = 10) => {
    store.watchPoll(at(time, day));
    await updater.tick(at(time, day));
  };
  /** The first round makes the schedule, the second is its hour. */
  const start = async () => {
    await round('01:40');
    await round(NIGHT);
  };
  const row = (time: string) => updater.view(at(time))[0]!;
  return { store, updater, unit, now, before, asked, notices, round, start, row, close: () => store.close() };
}

test('F-256-T18: the newest commit that passed is one with every check of its push ended well', () => {
  const run = (head_sha: string, status = 'completed', conclusion: string | null = 'success', event = 'push') => ({
    head_sha,
    event,
    head_branch: 'main',
    status,
    conclusion,
  });
  assert.equal(newestPassed([run(B), run(B, 'in_progress', null), run(A), run(A, 'completed', 'skipped')]), A);
  assert.equal(newestPassed([run(B), run(B, 'completed', 'failure'), run(A)]), A);
  assert.equal(newestPassed([run(B, 'completed', 'success', 'schedule'), run(A)]), A);
  assert.equal(newestPassed([run(B, 'completed', 'failure')]), null);
});

test('F-256-T18: without the permission nothing starts; it is said once, and behind for a day is a finding with its age', async () => {
  const s = setup(defaultAutoUpdatePolicy());
  try {
    await s.start();
    await s.round('02:45');
    assert.deepEqual(s.asked, []);
    assert.equal(s.notices.length, 1);
    assert.match(
      s.notices[0]!,
      /^info: Oven runs a{9}; .* passed every check\. Update it, or allow its updates, in Health\.$/,
    );
    assert.deepEqual(
      [s.row('02:46').look.state, s.row('02:46').behind, s.row('02:46').look.since],
      ['found', s.now.since, s.now.since],
    );
  } finally {
    s.close();
  }
});

test('F-256-T18: allowed, it waits for the hours of the policy and for what would end, and says so', async () => {
  const s = setup();
  try {
    await s.round('09:40');
    await s.round('09:45');
    assert.deepEqual(s.asked, [], 'by day');
    s.now.hold = 'A terminal would end.';
    await s.round('23:45');
    assert.deepEqual(s.asked, []);
    assert.equal(s.row('23:46').hold, 'A terminal would end.');
    s.now.hold = null;
    await s.round('23:50');
    assert.deepEqual(s.asked, ['update b']);
    await s.round('23:55');
    assert.deepEqual(s.asked, ['update b'], 'one at a time');
  } finally {
    s.close();
  }
});

test('F-256-T18: done only once the new commit runs and all still works after the queues had their time', async () => {
  const s = setup();
  try {
    await s.start();
    assert.equal(s.row('01:46').last?.state, 'updating');
    s.now.runs = B;
    await s.round('01:50');
    assert.equal(s.row('01:51').last?.state, 'looking');
    await s.round('02:03');
    assert.deepEqual([s.row('02:04').last?.state, s.row('02:04').last?.proven], ['done', true]);
    // Somebody put another version there by hand: that it ended well is not proven any more.
    s.now.runs = A;
    s.now.policy = defaultAutoUpdatePolicy();
    await s.round('02:45');
    assert.equal(s.row('02:46').last?.state, 'looking');
  } finally {
    s.close();
  }
});

test('F-256-T18: what stopped working brings the version before back, once, and it is said', async () => {
  const s = setup();
  try {
    await s.start();
    s.now.runs = B;
    s.now.wrong = ['beta is missing in the Summary.'];
    await s.round('01:50');
    await s.round('02:05');
    assert.deepEqual(s.asked, ['update b'], 'a restart takes its time');
    s.now.hold = 'Something it is doing would end.';
    await s.round('02:20');
    await s.round('02:25');
    assert.deepEqual(s.asked, ['update b'], 'going back ends nothing either');
    assert.equal(s.notices.length, 1);
    s.now.hold = null;
    await s.round('02:30');
    assert.deepEqual(s.asked, ['update b', 'back a']);
    s.now.wrong = [];
    await s.round('02:45');
    await s.round('02:50');
    assert.equal(s.row('02:51').last?.state, 'undone');
    assert.match(s.notices.at(-1)!, /^important: Oven is back at a{9}: with b{9}, beta is missing/);
    await s.round('03:45');
    assert.deepEqual(s.asked, ['update b', 'back a'], 'the same version is not tried again');
    assert.equal(s.updater.triedBadly('oven', B), true);
  } finally {
    s.close();
  }
});

test('F-256-T18: an update by somebody else is looked after; without the permission it is only said', async () => {
  const s = setup(defaultAutoUpdatePolicy());
  try {
    await s.start();
    s.now.runs = B;
    s.now.wrong = ['The Rules page does not answer: invented.'];
    await s.round('01:50');
    await s.round('02:20');
    assert.deepEqual(s.asked, []);
    assert.equal(s.row('02:21').last?.state, 'failed');
    assert.match(s.notices.at(-1)!, /did not work: The Rules page does not answer/);
  } finally {
    s.close();
  }
});

test('F-256-T18: one that does not start, or never brings its commit, failed', async () => {
  const s = setup();
  try {
    s.now.broken = true;
    await s.start();
    assert.equal(s.row('01:46').last?.state, 'failed');
    const t = setup();
    await t.start();
    await t.round('02:30');
    assert.match(t.row('02:31').last?.why ?? '', /still does not run b{9}/);
    t.close();
  } finally {
    s.close();
  }
});

test('F-256-T18: the owner can press for one now, by day and without the permission, but not over a hold', async () => {
  const s = setup(defaultAutoUpdatePolicy());
  try {
    await s.round('09:40');
    await s.round('09:45');
    s.now.hold = 'Its folder has changes nobody committed.';
    await assert.rejects(s.updater.once('oven', at('09:46')), /changes nobody committed/);
    s.now.hold = null;
    await s.updater.once('oven', at('09:47'));
    assert.deepEqual(s.asked, ['update b']);
    await assert.rejects(s.updater.once('oven', at('09:48')), /under way/);
  } finally {
    s.close();
  }
});

test('F-256-T18: the permission of one app leaves the others and the switch of NERV as they are', () => {
  const now = at('12:00');
  const one = withTarget(defaultAutoUpdatePolicy(), 'app:oven', true, now);
  assert.deepEqual([one.enabled, one.targets, one.channels], [true, ['app:oven'], ['main']]);
  const two = withTarget({ ...one, targets: ['NERV-11', 'app:oven'] }, 'app:oven', false, now);
  assert.deepEqual([two.enabled, two.targets], [true, ['NERV-11']]);
  assert.equal(withTarget(one, 'app:oven', false, now).enabled, false);
  // Switched off, it allowed nobody: one permission does not wake the old ones.
  assert.deepEqual(withTarget({ ...two, enabled: false }, 'app:oven', true, now).targets, ['app:oven']);
});

test('F-256-T18: an app whose Open button would go, or with something unsaved, is not updated by itself', () => {
  const row = (more: Partial<AppRow>): AppRow => ({
    id: 'oven',
    kind: 'mac',
    name: 'Oven',
    address: 'http://127.0.0.1:4310',
    state: 'running',
    buttons: ['open', 'update'],
    busy: false,
    update: { installed: A, newest: B },
    ...more,
  });
  assert.equal(appHold(row({}), B), null);
  assert.match(appHold(row({ state: 'changed', buttons: [] }), B)!, /Open button/);
  assert.match(appHold(row({ busy: true }), B)!, /unsaved/);
  assert.match(appHold(row({ busy: null }), B)!, /does not say/);
  assert.match(appHold(row({}), A)!, /does not have that version/);
  assert.match(appHold(row({ buttons: ['open'] }), B)!, /how to build/);
});

test('F-256-T18: NERV goes back only through its own guards, and a refusal is said', async () => {
  const seen: unknown[] = [];
  let outcome: 'started' | 'refused' = 'started';
  const nerv = nervUnit({
    commit: B,
    target: 'NERV-11',
    main: async () => ({ commit: B, since: null }),
    runs: async () => 1,
    approvals: async () => 0,
    evaluate: async (input) => {
      seen.push(input);
      const { target } = input;
      return { outcome, enabled: true, target, channel: 'main', revision: A, reasons: ['invented'], recovery: [] };
    },
  });
  assert.equal(nerv.update, undefined, 'its own schedule updates it');
  assert.match((await nerv.hold(A))!, /would end/);
  await nerv.back!(A);
  assert.deepEqual(seen, [{ target: 'NERV-11', channel: 'main', revision: A }]);
  outcome = 'refused';
  await assert.rejects(nerv.back!(A), /invented/);
});

test('F-256-T18: Coordinator is pulled forward to the commit that passed, and back, in an invented folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'nerv-updater-'));
  try {
    const git = (dir: string, ...args: string[]) =>
      execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
        encoding: 'utf8',
        env: gitCommandEnv(),
      }).trim();
    const origin = join(root, 'origin');
    execFileSync('git', ['init', '-q', '-b', 'main', origin], { env: gitCommandEnv() });
    const commit = (file: string, text: string) => {
      writeFileSync(join(origin, file), text);
      git(origin, 'add', '-A');
      git(origin, 'commit', '-q', '-m', 'invented');
      return git(origin, 'rev-parse', 'HEAD');
    };
    const first = commit('index.js', '1');
    const folder = join(root, 'coordinator');
    execFileSync('git', ['clone', '-q', origin, folder], { env: gitCommandEnv() });
    const passed = commit('index.js', '2');
    commit('index.js', '3');
    const clones = join(root, 'clones');
    execFileSync('git', ['clone', '-q', '--bare', origin, join(clones, 'coordinator.git')], { env: gitCommandEnv() });
    let restarts = 0;
    const runs = [{ head_sha: passed, event: 'push', head_branch: 'main', status: 'completed', conclusion: 'success' }];
    const unit = coordinatorUnit(
      mainReader(clones, async () => JSON.stringify(runs)),
      { service: async () => ({ folder, started: new Date(Date.now() + 1000) }), restart: async () => restarts++ },
    );
    assert.equal(await unit.running(), first);
    const { commit: to, since } = await unit.newest(first);
    assert.equal(to, passed);
    assert.ok(since);
    assert.equal(await unit.hold(to), null);
    writeFileSync(join(folder, 'index.js'), 'by hand');
    assert.match((await unit.hold(to))!, /nobody committed/);
    git(folder, 'checkout', '-q', '--', '.');
    await unit.update!(to);
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), restarts], [passed, 1]);
    assert.deepEqual(await unit.newest(passed), { commit: passed, since: null });
    await unit.back!(first);
    assert.deepEqual([git(folder, 'rev-parse', 'HEAD'), restarts], [first, 2]);
    const locked = commit('package-lock.json', '{}');
    assert.match((await unit.hold(locked))!, /packages changed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('F-256-T18: the look after an update reads the pages: every project with its steps, the queues, the rules', async () => {
  const pages: Record<string, unknown> = {
    '/': '<html>',
    '/api/live-index/health': { state: 'ready', projects: [{ repo: 'alpha' }, { repo: 'beta' }] },
    '/api/live-index/graph': { state: 'ready', graph: { nodes: [{ id: 'alpha:F-001-T01' }] } },
    '/api/queues/health': { queues: [{ state: 'working' }, { state: 'idle' }] },
    '/api/live-index/rules': { state: 'ready' },
  };
  const get = async (path: string) => {
    if (!(path in pages)) throw new Error('HTTP 500');
    return pages[path];
  };
  const before = await readBefore(get);
  assert.deepEqual(before, { steps: { alpha: 1, beta: 0 }, moving: 1, idle: 1 });
  assert.deepEqual(await lookAfter(get, before), []);
  pages['/api/live-index/graph'] = { state: 'ready', graph: { nodes: [] } };
  pages['/api/live-index/health'] = { state: 'ready', projects: [{ repo: 'alpha' }] };
  pages['/api/queues/health'] = { queues: [{ state: 'idle' }, { state: 'idle' }] };
  delete pages['/api/live-index/rules'];
  assert.deepEqual(await lookAfter(get, before), [
    'alpha has no steps in the Summary.',
    'beta is missing in the Summary.',
    'No queue starts anything any more.',
    'The Rules page does not answer: HTTP 500.',
  ]);
});

test('F-256-T72: bases or open things that cannot be read stop no update, and it is said after it', async () => {
  const s = setup();
  try {
    const broken = units.besideNerv(async () => {
      throw new Error('HTTP 503');
    }, s.store.db);
    const before = await broken.now();
    assert.ok(before.kept, 'what could be read is kept');
    assert.equal(before.bases, undefined, 'not read is not "no other base"');
    assert.match(
      (await broken.also({ ...BEFORE, ...before }, at(NIGHT).toISOString())).join(' '),
      /not read before the update: HTTP 503/,
    );

    const closed = new Store(':memory:');
    const lost = units.besideNerv(async () => [], closed.db);
    closed.close();
    const unread = await lost.now();
    assert.deepEqual([unread.bases, unread.kept], [{}, undefined]);
    assert.match(
      (await lost.also({ ...BEFORE, bases: {}, kept: { reminders: ['1'] } }, at(NIGHT).toISOString())).join(' '),
      /cannot be read/,
    );

    // A look that throws leaves no run open for ever.
    s.unit.also = async () => {
      throw new Error('invented');
    };
    await s.start();
    s.now.runs = B;
    await s.round('01:50');
    await s.round('02:20');
    assert.equal(s.row('02:21').last?.state, 'done');
    assert.match(s.notices.at(-1)!, /invented/);
  } finally {
    s.close();
  }
});

/** NERV's update looked at with the real look at the other bases, on an invented list of bases. */
async function withBases() {
  const s = setup();
  const base = (baseId: string, more: object = {}) => ({
    baseId,
    status: 'enrolled',
    self: false,
    online: true,
    health: { state: 'online', reasons: [] as string[] },
    lastSeen: at('01:45').toISOString() as string | null,
    ...more,
  });
  const pages = { bases: [base('NERV-11', { self: true }), base('NERV-02'), base('NERV-03', { online: false })] };
  const beside = units.besideNerv(async () => pages.bases, s.store.db);
  Object.assign(s.before, await beside.now());
  s.unit.also = beside.also;
  await s.start();
  s.now.runs = B;
  await s.round('01:50');
  return { s, base, pages };
}

test('F-256-T72: a second base that did not come back is named, and the version of this one stays', async () => {
  const { s, base, pages } = await withBases();
  try {
    pages.bases[1] = base('NERV-02', { online: false, health: null });
    await s.round('02:05');
    assert.equal(s.row('02:06').last?.state, 'looking', 'a base takes its time too');
    await s.round('02:20');
    assert.equal(s.row('02:21').last?.state, 'done', 'this base runs the version well');
    assert.equal(s.row('02:21').last?.why, 'NERV-02 did not come back after the update.', 'the page keeps it');
    assert.equal(
      s.notices.at(-1),
      'important: Oven was updated to bbbbbbbbb, and something beside it is not well: NERV-02 did not come back after the update.',
    );
    assert.equal(
      inItalian(
        'Oven was updated to bbbbbbbbb, and something beside it is not well: NERV-02 did not come back after the update.',
      ),
      'Oven è stato aggiornato a bbbbbbbbb, e qualcosa accanto non va bene: NERV-02 non è tornata dopo l’aggiornamento.',
    );
    assert.equal(s.updater.triedBadly('oven', B), false, 'a good version is never refused for another base');
    assert.deepEqual(s.asked, ['update b'], 'going back here brings no other base back');
  } finally {
    s.close();
  }
});

test('F-256-T72: a base that was away already when the update came is not said to have gone with it', async () => {
  const { s, base, pages } = await withBases();
  try {
    pages.bases[1] = base('NERV-02', { online: false, health: null, lastSeen: at('01:20').toISOString() });
    await s.round('02:05');
    assert.equal(s.row('02:06').last?.state, 'done');
    assert.deepEqual(s.notices, []);
  } finally {
    s.close();
  }
  const t = await withBases();
  try {
    t.pages.bases[1] = t.base('NERV-02', { online: false, health: null, lastSeen: null });
    await t.s.round('02:20');
    assert.match(t.s.notices.at(-1)!, /NERV-02 did not come back/, 'not known is said, not taken for well');
  } finally {
    t.s.close();
  }
});

test('F-256-T72: an update that failed or went back says too what vanished with it', async () => {
  const lost = 'Open before and gone now: 1 reminder.';
  for (const back of [false, true]) {
    const s = setup(back ? ALLOWED : defaultAutoUpdatePolicy());
    try {
      s.unit.also = async () => [lost];
      await s.start();
      s.now.runs = B;
      s.now.wrong = ['The page does not answer.'];
      await s.round('01:50');
      await s.round('02:20');
      if (back) {
        assert.equal(s.now.runs, A, 'it went back');
        s.now.wrong = [];
        await s.round('02:35');
        assert.equal(s.row('02:36').last?.state, 'back', 'the other bases get their time after the way back too');
        await s.round('02:50');
      }
      assert.equal(s.row('02:51').last?.state, back ? 'undone' : 'failed');
      assert.ok(s.notices.at(-1)!.endsWith(`The page does not answer. ${lost}`), s.notices.at(-1));
      assert.match(
        inItalian(s.notices.at(-1)!.replace(/^important: /, '')),
        /Prima aperti e ora spariti: 1 promemoria\.$/,
      );
    } finally {
      s.close();
    }
  }
});

test('F-256-T72: a second base that came back worse is named with its reasons; one the owner took out is not', async () => {
  const { s, base, pages } = await withBases();
  try {
    pages.bases[1] = base('NERV-02', { health: { state: 'degraded', reasons: ['brain process not alive'] } });
    await s.round('02:20');
    assert.match(s.notices.at(-1)!, /NERV-02 works worse since the update: brain process not alive\.$/);
    assert.equal(
      inItalian('NERV-02 works worse since the update: invented.'),
      'NERV-02 funziona peggio dopo l’aggiornamento: invented.',
    );
    assert.equal(
      inItalian('NERV-02 did not come back after the update.'),
      'NERV-02 non è tornata dopo l’aggiornamento.',
    );
  } finally {
    s.close();
  }
  const t = await withBases();
  try {
    t.pages.bases[1] = t.base('NERV-02', { status: 'revoked', online: false });
    await t.s.round('02:05');
    assert.equal(t.s.row('02:06').last?.state, 'done');
    assert.deepEqual(t.s.notices, []);
  } finally {
    t.s.close();
  }
});

test('F-256-T72: bases that cannot be read are no good end', async () => {
  const { s, pages } = await withBases();
  try {
    Object.defineProperty(pages, 'bases', {
      get() {
        throw new Error('HTTP 503');
      },
    });
    await s.round('02:20');
    assert.match(s.notices.at(-1)!, /The other bases cannot be read: HTTP 503\.$/);
  } finally {
    s.close();
  }
});

test('F-256-T18: the owner allows one on its page, and only the owner', async () => {
  const s = setup(defaultAutoUpdatePolicy());
  await s.start();
  let saved = defaultAutoUpdatePolicy();
  const store = Object.assign(s.store, { updater: s.updater });
  const token = 'u'.repeat(32);
  const api = makeServer(store, token, {
    readUpdatePolicy: () => saved,
    saveUpdatePolicy: (p) => (s.now.policy = saved = p),
  });
  await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
  const url = `http://127.0.0.1:${(api.address() as AddressInfo).port}/api/updater`;
  const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const post = (body: object, how = headers) =>
    fetch(`${url}/allow`, { method: 'POST', headers: how, body: JSON.stringify(body) });
  try {
    assert.equal((await fetch(url)).status, 401);
    const { units } = (await (await fetch(url, { headers })).json()) as { units: { id: string; allowed: boolean }[] };
    assert.deepEqual(
      units.map((u) => [u.id, u.allowed]),
      [['oven', false]],
    );
    assert.equal((await post({ unit: 'oven', allowed: true }, { ...headers, authorization: 'Bearer x' })).status, 401);
    assert.deepEqual(saved.targets, []);
    const after = (await (await post({ unit: 'oven', allowed: true })).json()) as { units: { allowed: boolean }[] };
    assert.deepEqual([after.units[0]!.allowed, saved.targets], [true, ['service:oven']]);
    assert.equal((await post({ unit: 'lamp', allowed: true })).status, 400);
    assert.equal((await post({ unit: 'oven' })).status, 400);
  } finally {
    await new Promise<void>((done) => {
      api.close(() => done());
      api.closeAllConnections();
    });
    s.close();
  }
});
