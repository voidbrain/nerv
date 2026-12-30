// F-130-T02: the workspace Health section reads the same API data as the old dashboard's live.js. The join test serves
// /api/doctor and /api/health/metrics from a real server over an in-memory store and feeds the answers to the view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Store } from '../src/store.ts';
import { makeServer } from '../src/server.ts';
import { defaultPolicy } from '../src/policy.ts';
import { HealthSampleStore } from '../src/health-samples.ts';
import {
  degradedBanner,
  detailSections,
  diagnostics,
  doctorChatLine,
  doctorProblems,
  doctorRunView,
  healthRows,
  lastAttempt,
  redactSecrets,
  updaterView,
} from '../src/health-view.ts';

// live.js's own function, read from the file, so the two pages are compared on the same input.
function liveFunction(name: string): (...args: unknown[]) => unknown {
  const src = readFileSync('web/public/dashboard/live.js', 'utf8');
  const start = src.indexOf(`function ${name}(`);
  const body = src.slice(start, src.indexOf('\n  }\n', start) + 4);
  return new Function(`return (${body});`)() as (...args: unknown[]) => unknown;
}

const doctor = {
  processes: { nervous: 4242, brain: 4343, brainAlive: true },
  models: { roles: { misato: 'local (aurora:12b)', casper: 'local (aurora:3b)' } },
  routes: { local: { state: 'ok' }, cloud: { state: 'down', since: '2030-01-01T10:15:00Z', error: 'timeout' } },
  database: { quick_check: 'ok' },
  schema: { user_version: 41 },
  pending: { count: 3 },
  push: { devices: 1, unpaired: 0, last: { ok: true, status: 201, at: '2030-01-01T09:00:00Z' } },
  degraded: ['disk nearly full'],
  build: { version: '1.900', shortCommit: 'abcdef1' },
  revisionSkew: { skewed: false, checkoutCommit: 'abcdef1234' },
  update: { status: 'update-available', availableRevision: '1234567890', channel: 'main' },
};

test('F-130-T02: doctor problems and the chat line match live.js for the same doctor answer', () => {
  const liveProblems = liveFunction('doctorProblems');
  for (const d of [
    doctor,
    {},
    {
      processes: { nervous: 0, brainAlive: false },
      models: 'brain unavailable',
      database: { quick_check: 'bad page' },
    },
    { revisionSkew: { skewed: true }, fleet: { error: 'peer gone' }, database: { quick_check: 'ok' } },
  ])
    assert.deepEqual(doctorProblems(d, 'en'), liveProblems(d), JSON.stringify(d));
  // The chat line calls doctorProblems inside live.js; the same words come out here.
  const run = { at: '2030-01-01T10:00:00Z', result: doctor };
  assert.equal(doctorChatLine(run, 'en'), 'Doctor: 1 problem · details in Health.');
  assert.equal(
    doctorChatLine({ at: run.at, error: { status: 401, message: 'x' } }, 'en'),
    'Doctor: refused (401) · details in Health.',
  );
  assert.equal(
    doctorChatLine({ at: run.at, error: { message: 'x' } }, 'it'),
    'Doctor: servizio irraggiungibile · dettagli in Salute.',
  );
});

test('F-130-T02: rows, banner, run block, updater and last attempt read as live.js does, in English and Italian', () => {
  const rows = healthRows(doctor, null, 'en');
  assert.deepEqual(
    rows.map((r) => [r.label, r.tone]),
    [
      ['Scheduler (nervous)', 'ok'],
      ['Brain process', 'ok'],
      ['S² local route', 'ok'],
      ['Umbilical cloud', 'danger'],
      ['Misato', 'ok'],
      ['Casper', 'ok'],
      ['Central Dogma (SQLite)', 'ok'],
      ['Pending reminders', 'ok'],
      ['Phone push', 'ok'],
      ['Update availability', 'warn'],
    ],
  );
  assert.equal(rows[0]!.text, 'pid 4242');
  assert.match(rows[3]!.text, /^down since \d\d:\d\d · timeout$/);
  assert.equal(rows[6]!.text, 'schema 41 · ok');
  assert.match(rows[8]!.text, /^1 device · last ok \(201\) · 1 Jan 2030$/);
  assert.equal(rows[9]!.text, 'update available · 1234567 (main)');
  assert.equal(healthRows(doctor, null, 'it')[1]!.label, 'Processo Brain');
  // The update read on its own wins over the doctor's copy; none at all leaves the row out.
  assert.equal(
    healthRows(doctor, { status: 'up-to-date', runningRevision: 'fedcba9876' }, 'en').at(-1)!.text,
    'up to date · fedcba9 (main)',
  );
  assert.equal(healthRows({ ...doctor, update: undefined }, null, 'en').at(-1)!.label, 'Phone push');
  // F-130-T47: the banner gets its general hint back.
  assert.deepEqual(degradedBanner(doctor, 'en'), {
    title: 'DEGRADED',
    reasons: ['disk nearly full'],
    hint: 'Review the system notices in config.json, or run "nerv doctor".',
  });
  assert.match(degradedBanner(doctor, 'it')!.hint, /config\.json.*nerv doctor/);
  assert.match(degradedBanner({ degraded: ['local route down since 9:00'] }, 'en')!.title, /Dummy Plug/);
  assert.equal(degradedBanner({ degraded: [] }, 'en'), null);
  const view = doctorRunView({ at: '2030-01-01T10:00:00Z', result: doctor }, 'en');
  assert.equal(view.title, 'Doctor · 1 problem');
  assert.deepEqual(view.lines, [
    'Revision 1.900 · abcdef1 · matches the checkout',
    'Database: integrity ok · schema 41 · 3 pending reminders',
    'Update: update available · 1234567 (main)',
  ]);
  assert.equal(doctorRunView({ at: 'x', error: { status: 401, message: 'no' } }, 'en').title, 'Doctor refused (401)');
  const up = updaterView(
    { state: 'refused', revision: '1234567890', at: '2030-01-01T10:00:00Z', reasons: ['dirty'] },
    'en',
  )!;
  assert.deepEqual(
    [up.tone, up.title, up.reasons, up.dismissible],
    ['warn', 'Update refused · 1234567', ['dirty'], true],
  );
  assert.equal(updaterView({ state: 'running', step: 'tests' }, 'it')!.title, 'Aggiornamento in corso · tests');
  assert.equal(updaterView(null, 'en'), null);
  assert.deepEqual(lastAttempt({ lastAttempt: { outcome: 'refused', reasons: ['busy'] } }, 'en'), {
    tone: 'warn',
    text: 'Last automatic attempt: refused · busy',
  });
});

test('F-130-T47: a value whose name holds token, secret, password, bearer, auth or privateKey reads [redacted], at any depth, in lists too', () => {
  const out = redactSecrets({
    name: 'kept',
    apiToken: 'invented-1',
    nested: { clientSecret: 'invented-2', deeper: [{ Password: 'invented-3', fine: 'kept' }, 'plain'] },
    list: [{ bearerValue: 'invented-4' }, [{ authHeader: 'invented-5', privateKeyPem: 'invented-6' }]],
    object: { token: { inner: 'invented-7' } },
    medianPromptTokens: 812,
    ok: true,
    none: null,
  }) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.equal(out.name, 'kept');
  assert.equal(out.apiToken, '[redacted]');
  assert.equal(out.nested.clientSecret, '[redacted]');
  assert.deepEqual(out.nested.deeper, [{ Password: '[redacted]', fine: 'kept' }, 'plain']);
  assert.equal(out.list[0].bearerValue, '[redacted]');
  assert.deepEqual(out.list[1], [{ authHeader: '[redacted]', privateKeyPem: '[redacted]' }]);
  assert.equal(out.object.token, '[redacted]');
  // A count or a flag is not a secret: the prompt sizes keep their numbers.
  assert.equal(out.medianPromptTokens, 812);
  assert.equal(out.ok, true);
  assert.equal(out.none, null);
  assert.ok(!JSON.stringify(out).includes('invented'));
});

test('F-130-T47: the details name what the other Health parts do not show, secrets blanked', () => {
  const d = {
    instrumentality: { at: '2030-01-01T08:00:00Z', verdict: 'ok', apiToken: 'invented-a' },
    promptSizes: { local: { count: 4, medianPromptTokens: 800 } },
    usageSources: [{ provider: 'invented-provider', command: 'nerv usage read' }],
    desktopControl: { available: false, detail: 'not granted' },
    mcp: [
      { server: 'files', tools: 3 },
      { server: 'broken', error: 'cannot start' },
    ],
    coordinator: { epoch: 7, fence: 12, mode: 'primary', newestSeenEpoch: 7 },
  };
  const en = detailSections(d, 'en');
  assert.deepEqual(
    en.map((s) => [s.id, s.title]),
    [
      ['instrumentality', 'Last Instrumentality run'],
      ['promptSizes', 'Prompt sizes (last day)'],
      ['usageSources', 'Silent usage sources'],
      ['desktopControl', 'Desktop control'],
      ['mcp', 'MCP servers'],
      ['coordinator', 'Coordinator epoch and fence'],
    ],
  );
  const text = (id: string) => en.find((s) => s.id === id)!.text;
  assert.match(text('instrumentality'), /verdict/);
  assert.ok(!text('instrumentality').includes('invented-a'));
  assert.match(text('instrumentality'), /\[redacted\]/);
  assert.match(text('promptSizes'), /medianPromptTokens/);
  assert.match(text('usageSources'), /nerv usage read/);
  assert.match(text('desktopControl'), /not granted/);
  assert.match(text('mcp'), /files/);
  assert.match(text('mcp'), /cannot start/);
  assert.match(text('coordinator'), /"epoch": 7/);
  assert.match(text('coordinator'), /"fence": 12/);
  assert.equal(detailSections(d, 'it')[0]!.title, "Ultima esecuzione dell'Instrumentality");
  // A part the service does not report is still listed, with a plain word.
  assert.equal(detailSections({}, 'en').find((s) => s.id === 'mcp')!.text, 'not reported');
  assert.equal(detailSections({}, 'it').find((s) => s.id === 'mcp')!.text, 'non riportato');
});

test('F-130-T02 join: /api/doctor and /api/health/metrics from a real server give the Health rows and diagnostics', async () => {
  const store = new Store(':memory:', { policy: defaultPolicy, source: 'test' });
  new HealthSampleStore(store.db, { minIntervalMs: 100 }).record({
    sampledAtMs: Date.now(),
    rssBytes: 600 * 1024 * 1024,
    heapUsedBytes: 120 * 1024 * 1024,
    cpuUserUs: 100,
    cpuSystemUs: 50,
    eventLoopDelayMs: 12,
    pollCount: 9,
  });
  store.linkLoad.recordBytes('NERV-02', 512, 2048);
  const token = 'f'.repeat(32);
  const server = makeServer(store, token);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/`;
    const get = async (path: string) =>
      (await fetch(base + path, { headers: { authorization: 'Bearer ' + token } })).json();
    const rows = healthRows(await get('doctor'), null, 'en');
    const db = rows.find((r) => r.label === 'Central Dogma (SQLite)')!;
    assert.equal(db.tone, 'ok');
    assert.match(db.text, /^schema \d+ · ok$/);
    assert.equal(rows.find((r) => r.label === 'Pending reminders')!.text, '0');
    const d = diagnostics(await get('health/metrics'), 'en');
    assert.deepEqual(
      d.cards.map((c) => c.title),
      ['Service sample', 'Link · NERV-02'],
    );
    assert.equal(d.cards[0]!.pairs[0]!.text, '✗ warning · 9 polls');
    assert.equal(d.cards[1]!.pairs[2]!.text, '2.0 KB');
    assert.deepEqual(
      d.warnings.map((w) => w.key),
      ['sample:rssMb'],
    );
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    store.db.close();
  }
});

test('F-130-T33: Health says how old each credential is, which was refused, and how to put right what is wrong', () => {
  const row = (d: object, key: string, language: 'en' | 'it' = 'en') =>
    healthRows(d, null, language).find((r) => r.key === key);
  const credentials = { admin: { ageSeconds: 3 * 86_400 + 5 }, telegram: { ageSeconds: 86_400 }, cloud: null };
  assert.equal(row(doctor, 'credentials'), undefined, 'a service that does not say has no row');
  assert.deepEqual(row({ ...doctor, credentials, credentialFailures: {} }, 'credentials'), {
    key: 'credentials',
    label: 'Credentials',
    tone: 'ok',
    text: 'admin 3 days · telegram 1 day · cloud not set',
  });
  const refused = {
    ...doctor,
    credentials,
    credentialFailures: {
      telegram: { failing: true, last: '2030-01-01T09:00:00Z' },
      gmail: { failing: false, last: '2029-01-01T09:00:00Z' },
    },
  };
  const en = row(refused, 'credentials')!;
  assert.equal(en.tone, 'warn');
  assert.equal(en.text, 'telegram refused on 1 Jan 2030 · admin 3 days · telegram 1 day · cloud not set');
  assert.match(en.hint!, /nerv credentials list/);
  const it = row(refused, 'credentials', 'it')!;
  assert.match(
    it.text,
    /^telegram rifiutata il 1 gen 2030 · admin 3 giorni · telegram 1 giorno · cloud non impostata$/,
  );
  assert.match(it.hint!, /nerv credentials list/);

  // The other hints the old Doctor view gave, only where something is wrong.
  assert.deepEqual(
    healthRows(doctor, null, 'en').flatMap((r) => (r.hint ? [r.key] : [])),
    ['cloud'],
  );
  const broken = {
    processes: { nervous: 0, brain: 1, brainAlive: false },
    routes: { local: { state: 'down' } },
    database: { quick_check: 'bad page' },
  };
  assert.deepEqual(
    healthRows(broken, null, 'it').flatMap((r) => (r.hint ? [r.key] : [])),
    ['scheduler', 'brain', 'local', 'database'],
  );
});

test('B-516-T14: Health shows the gh NERV uses, warns when another is newer, and omits missing gh', () => {
  const row = (d: object, language: 'en' | 'it') => healthRows(d, null, language).find((r) => r.key === 'gh');
  assert.equal(row(doctor, 'en'), undefined, 'absent gh adds no row');
  assert.equal(row({ ...doctor, gh: { used: null, newer: null } }, 'en'), undefined, 'missing gh stays as today');

  const ok = { ...doctor, gh: { used: { version: '2.103.3', folder: '/opt/homebrew/bin' }, newer: null } };
  assert.deepEqual(row(ok, 'en'), {
    key: 'gh',
    label: 'GitHub CLI (gh)',
    tone: 'ok',
    text: '2.103.3 · /opt/homebrew/bin',
  });
  assert.deepEqual(row(ok, 'it'), {
    key: 'gh',
    label: 'GitHub CLI (gh)',
    tone: 'ok',
    text: '2.103.3 · /opt/homebrew/bin',
  });

  const newer = {
    ...doctor,
    gh: {
      used: { version: '2.82.1', folder: '/opt/homebrew/bin' },
      newer: { version: '2.103.3', folder: '/Users/alice/.local/bin' },
    },
  };
  const en = row(newer, 'en')!;
  assert.equal(en.tone, 'warn');
  assert.equal(en.text, '2.82.1 · /opt/homebrew/bin · newer 2.103.3 in /Users/alice/.local/bin');
  assert.ok(en.hint);
  assert.doesNotMatch(en.text + ' ' + en.hint, /\b[BF]-\d{3}\b/);

  const it = row(newer, 'it')!;
  assert.equal(it.tone, 'warn');
  assert.equal(it.text, '2.82.1 · /opt/homebrew/bin · più recente 2.103.3 in /Users/alice/.local/bin');
  assert.ok(it.hint);
  assert.notEqual(it.hint, en.hint);
  assert.doesNotMatch(it.text + ' ' + it.hint, /\b[BF]-\d{3}\b/);
});
