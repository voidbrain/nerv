// F-267-T01: `nerv update` says what it does while it works. The join: the real lifecycle (applyService on a stand-in
// Mac service) → the steps the Health page keeps → what the terminal prints. No real service, git or network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serviceFixture } from './mac-service-fixture.ts';
import { INSTALLED, movedHost, NEXT as TARGET, supported as macOnly } from './moved-service-fixture.ts';
import { nervUpdate, type NervUpdateDeps } from '../src/nerv-update.ts';
import { applyService, planService, serviceReceipt, type ServiceHost } from '../src/node-lifecycle-execution.ts';
import { drainingStep } from '../src/update-drain.ts';
import { updateProgress } from '../src/update-progress.ts';
import { markUpdaterRunning, readUpdaterStatus, withUpdaterSteps } from '../src/updater-status.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const OLD = 'a'.repeat(40);
const NEXT = 'c'.repeat(40);

/** A terminal or a log that keeps what is written to it. */
function screen(isTTY: boolean, columns = 200) {
  let text = '';
  return { isTTY, columns, write: (s: string) => ((text += s), true), text: () => text };
}
/** What stays on a terminal: a line rewritten in place shows only its last text. */
const shown = (text: string) =>
  text
    .split('\n')
    .map((l) => l.slice(l.lastIndexOf('\r') + 1).replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''))
    .filter(Boolean);
const git =
  (installed: string, next: string): NervUpdateDeps['git'] =>
  async (args) => {
    const ok = (out = '') => ({ status: 0, out, err: '' });
    if (args[0] === 'rev-parse') return ok(installed);
    if (args[0] === 'ls-remote') return ok(`${next}\trefs/heads/main`);
    if (args[0] === 'rev-list') return ok('2');
    if (args[0] === 'merge-base') return { status: 1, out: '', err: '' };
    return ok();
  };

async function update(
  host: ServiceHost,
  out: ReturnType<typeof screen>,
  options: {
    language?: 'en' | 'it';
    env?: NodeJS.ProcessEnv;
    installed?: string;
    next?: string;
    freeGB?: () => number;
  } = {},
) {
  const { language = 'en', installed = OLD, next = NEXT } = options;
  const health: string[] = [];
  const home = host.context.home;
  const progress = updateProgress(out, options.env ?? {}, language);
  const report = await nervUpdate(
    {
      host,
      git: git(installed, next),
      language,
      ...(options.freeGB ? { freeGB: options.freeGB } : {}),
      onStart: (run) => markUpdaterRunning(home, run),
      progress: {
        ...progress,
        step: (text) => {
          progress.step(text);
          health.push(readUpdaterStatus(home)?.step ?? '');
        },
      },
    },
    { check: false },
  );
  progress.done(report.ok);
  return { report, health };
}
async function running(f: ReturnType<typeof serviceFixture>) {
  const install = await planService(f.host, 'install');
  await applyService(f.host, install, install.digest);
}

for (const [language, steps, last] of [
  [
    'en',
    [
      'Checking for a new version',
      'Fetching ccccccc into the install folder',
      'Checking the update plan',
      'Stopping the service',
      'Checking the update plan',
      'Backing up the data',
      'Trying the new version on a copy of the data',
      'Installing the dependencies',
      'Building ccccccc',
      'Starting the service again',
      'Checking that NERV answers',
    ],
    'NERV is updated: aaaaaaa → ccccccc.',
  ],
  [
    'it',
    [
      'Cerco una nuova versione',
      'Scarico ccccccc nella cartella di installazione',
      'Controllo il piano di aggiornamento',
      'Fermo il servizio',
      'Controllo il piano di aggiornamento',
      'Faccio una copia dei dati',
      'Provo la nuova versione su una copia dei dati',
      'Installo le dipendenze',
      'Compilo ccccccc',
      'Riavvio il servizio',
      'Controllo che NERV risponda',
    ],
    'NERV è aggiornato: aaaaaaa → ccccccc.',
  ],
] as const) {
  test(
    `F-267-T01 (${language}): a log gets one plain line as each step starts and one as it ends`,
    supported,
    async () => {
      const f = serviceFixture();
      try {
        await running(f);
        const out = screen(false);
        const { report, health } = await update(f.host, out, { language });
        assert.equal(report.ok, true, report.lines.join('\n'));
        assert.ok(!/[\r\x1b]/.test(out.text()), 'no moving sign, no colour');
        const lines = out.text().trimEnd().split('\n');
        const done = language === 'it' ? 'fatto' : 'done';
        assert.deepEqual(
          lines.filter((_, i) => i % 2 === 0),
          steps.map((s) => `${s}…`),
        );
        lines
          .filter((_, i) => i % 2 === 1)
          .forEach((l, i) => assert.match(l, new RegExp(`^${steps[i]}: ${done}, [\\d.]+ (ms|s)$`)));
        assert.ok(report.lines.includes(last), report.lines.join('\n'));
        assert.deepEqual(health.slice(1), steps.slice(1), 'the Health page shows the same words');
      } finally {
        f.close();
      }
    },
  );
}

test(
  'F-267-T01: a terminal keeps one line per step with its time; the running one moves; NO_COLOR has no colour',
  supported,
  async () => {
    for (const [env, colour] of [
      [{}, true],
      [{ NO_COLOR: '1' }, false],
    ] as const) {
      const f = serviceFixture();
      try {
        await running(f);
        f.setBeforeCommand(async (step) => {
          if (step === 'build') await new Promise((r) => setTimeout(r, 350));
        });
        const out = screen(true);
        await update(f.host, out, { env });
        const kept = shown(out.text());
        assert.equal(kept.length, 11);
        for (const line of kept) assert.match(line, /^✓ .+ [\d.]+ (ms|s)$/);
        const signs = new Set([...out.text().matchAll(/([⠀-⣿]) Building/g)].map((m) => m[1]));
        assert.ok(signs.size >= 2, 'the sign moved while it built');
        assert.equal(/\x1b\[\d*m/.test(out.text()), colour);
      } finally {
        f.close();
      }
    }
  },
);

test('F-267-T01: TERM=dumb is a log; a long running step stays on one line of a narrow terminal', async () => {
  const dumb = screen(true);
  const p = updateProgress(dumb, { TERM: 'dumb' }, 'en');
  p.step('One');
  p.step('One');
  p.done(false);
  assert.match(dumb.text(), /^One…\nOne: failed, \d+ ms\n$/, 'the same step again is one line');

  const narrow = screen(true, 30);
  const q = updateProgress(narrow, { NO_COLOR: '1' }, 'en');
  q.step('Waiting for a job with a long name until 21:30');
  await new Promise((r) => setTimeout(r, 150));
  for (const frame of narrow.text().split('\r').filter(Boolean))
    assert.ok(frame.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').length < 30, frame);
  q.done(true);
  assert.match(narrow.text(), /Waiting for a job with a long name until 21:30 .*\n$/, 'the kept line is whole');
});

test('F-267-T01: refused for a slow health check: first that nothing changed and to try again', supported, async () => {
  for (const [language, first, failed] of [
    ['en', /^Nothing changed: .*health check.* Try again in a minute/, /^Checking the update plan: failed, /m],
    ['it', /^Non è cambiato niente: .*Riprova tra un minuto/, /^Controllo il piano di aggiornamento: non riuscito, /m],
  ] as const) {
    const m = await movedHost({ timeoutMs: 200, attempts: 2 });
    try {
      m.state.registered = true;
      await m.serveDoctor(INSTALLED, () => {}); // never answers
      const out = screen(false);
      const { report } = await update(m.host, out, { language, installed: INSTALLED, next: TARGET });
      assert.equal(report.result?.outcome, 'refused');
      assert.match(report.lines[0]!, first);
      assert.match(out.text(), failed);
      assert.ok(!m.state.calls.some((c) => c[0] === 'launchctl' && c[1] === 'bootout'));
    } finally {
      await m.close();
    }
  }
});

test('F-267-T01: the promise that nothing changed is not made when the service was stopped and started again', async () => {
  const slow =
    'NERV did not answer its health check within 5 s (3 attempts, 15.0 s in all; the machine may be busy), so the running service could not be confirmed as this install. Nothing was stopped; try again in a minute.';
  const home = mkdtempSync(join(tmpdir(), 'nerv-f267-'));
  let stopped = false;
  const host = {
    context: { userHome: home, home, source: join(home, 'app') },
    inspect: async () => ({ registration: 'owned', runtime: 'owned' }),
  } as unknown as ServiceHost;
  try {
    const out = screen(false);
    const progress = updateProgress(out, {}, 'en');
    const report = await nervUpdate(
      {
        host,
        git: git(OLD, NEXT),
        progress,
        plan: async (_h, action) =>
          ({
            action,
            digest: 'd'.repeat(64),
            blockers: action !== 'update' ? [] : [stopped ? slow : 'Stop the selected service and descendants first.'],
          }) as never,
        applyPlan: async (_h, p) => {
          stopped = p.action === 'stop';
          return { state: 'completed', digest: p.digest } as never;
        },
      },
      { check: false },
    );
    progress.done(report.ok);
    assert.equal(report.result?.outcome, 'refused');
    assert.doesNotMatch(report.lines.join('\n'), /^Nothing changed/m);
    assert.match(out.text(), /Starting the service again: done, /, 'the start itself went well');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-267-T01: the dashboard updater records and logs the same steps', supported, async () => {
  const f = serviceFixture();
  try {
    await running(f);
    const stop = await planService(f.host, 'stop');
    await applyService(f.host, stop, stop.digest);
    const home = f.host.context.home;
    markUpdaterRunning(home, { channel: 'main', revision: NEXT });
    const seen: string[] = [];
    const deps = withUpdaterSteps(home, { resolveUpdate: async () => assert.fail('unused') }, 'it', {
      step: (text) => seen.push(`${text} | ${readUpdaterStatus(home)?.step}`),
      done: () => {},
    });
    const plan = await deps.plan!(f.host, 'update', NEXT);
    await deps.applyPlan!(f.host, plan, plan.digest);
    assert.ok(seen.includes('Compilo ccccccc | Compilo ccccccc'), seen.join('\n'));
  } finally {
    f.close();
  }
});

test('F-267-T01: an output that closes half-way (nerv update | head -1) never stops the update', async () => {
  const module = new URL('../src/update-progress.ts', import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { updateProgress } from ${JSON.stringify(module)};
       const p = updateProgress(process.stdout, {}, 'en');
       p.step('one');
       await new Promise((r) => process.stdin.once('data', r)); // the reader has gone
       for (const s of ['two', 'three', 'four']) { p.step(s); await new Promise((r) => setTimeout(r, 20)); }
       console.error('reached the end');
       process.exit(0);`,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let err = '';
  child.stderr.on('data', (d: Buffer) => (err += d));
  await new Promise((r) => child.stdout.once('data', r));
  const closed = new Promise((r) => child.stdout.once('close', r));
  child.stdout.destroy();
  await closed;
  child.stdin.write('go');
  const code = await new Promise((r) => child.once('close', r));
  assert.match(err, /reached the end/);
  assert.equal(code, 0);
});

test('F-267-T01: waiting for jobs: the latest time and how to cancel are readable at 80 columns', async () => {
  for (const [language, time, cancel] of [
    ['en', /Waiting until \d\d:\d\d at the latest/, /nerv update --cancel-drain` cancels/],
    ['it', /Aspetto al massimo fino alle \d\d:\d\d/, /nerv update --cancel-drain` annulla/],
  ] as const) {
    const wait = { jobs: ['f-223-t08-a2c4e6f8', 'b-501-t01-290e1acb'], until: '2026-12-14T21:30:00.000Z' };
    const { text, hint } = drainingStep(wait, language);
    const terminal = screen(true, 80);
    const p = updateProgress(terminal, { NO_COLOR: '1' }, language);
    p.step(text, hint);
    p.step(text, hint);
    await new Promise((r) => setTimeout(r, 150));
    const lines = terminal.text().split('\n');
    assert.equal(lines.length, 2, 'the hint once on its own line, then the running one');
    assert.match(lines[0]!, cancel);
    for (const frame of lines[1]!.split('\r').filter(Boolean)) {
      assert.match(frame, time);
      assert.ok(frame.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').length < 80, frame);
    }
    p.done(true);
    assert.match(terminal.text(), /b-501-t01-290e1acb/, 'the kept line names every job');

    const log = screen(false);
    updateProgress(log, {}, language).step(text, hint);
    assert.match(log.text(), time);
    assert.match(log.text(), cancel);
  }
});

test('F-267-T01: "nothing changed" is not said when this run released a stop', supported, async () => {
  const slow =
    'NERV did not answer its health check within 5 s, so the running service could not be confirmed as this install. Nothing was stopped; try again in a minute.';
  const f = serviceFixture();
  try {
    await running(f);
    // Another process began a stop that did not finish, and has ended since.
    const url = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { serviceFixture } from ${url('./mac-service-fixture.ts')};
         import { applyService, planService } from ${url('../src/node-lifecycle-execution.ts')};
         const f = serviceFixture(${JSON.stringify(f.directory)});
         f.setBeforeCommand(() => { f.setManager(false); throw Error('Neutral failure'); });
         const p = await planService(f.host, 'stop');
         await applyService(f.host, p, p.digest).catch(() => console.log(p.digest));`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    let digest = '';
    child.stdout.on('data', (d: Buffer) => (digest += d));
    await new Promise((r) => child.once('close', r));
    const receipt = serviceReceipt(f.host, digest.trim());
    assert.ok('fence' in receipt && receipt.state === 'uncertain');
    const report = await nervUpdate(
      {
        host: f.host,
        git: git(OLD, NEXT),
        plan: async (host, action, revision) => ({ ...(await planService(host, action, revision)), blockers: [slow] }),
      },
      { check: false, releaseStop: receipt.fence },
    );
    const text = report.lines.join('\n');
    assert.match(text, /Released the stop/, text);
    assert.equal(report.result?.outcome, 'refused');
    assert.doesNotMatch(text, /Nothing changed/);
  } finally {
    f.close();
  }
});

test(
  'F-267-T01: a config.json that cannot be read ends as failed on the Health page, never as running',
  macOnly,
  async () => {
    const m = await movedHost();
    try {
      writeFileSync(join(m.c.home, 'config.json'), '{ not json');
      // With no usable PATH no command of the machine can run.
      const child = spawn(
        process.execPath,
        [new URL('../src/cli.ts', import.meta.url).pathname, 'nodes', 'self-update', '--revision', TARGET],
        { env: { HOME: m.f.directory, NERV_HOME: m.c.home, NERV_INSTALL: m.c.source, PATH: '/nonexistent' } },
      );
      let out = '';
      child.stderr.on('data', (d: Buffer) => (out += d));
      const code = await new Promise((r) => child.once('close', r));
      assert.notEqual(code, 0);
      assert.equal(readUpdaterStatus(m.c.home)?.state, 'failed', out);
    } finally {
      await m.close();
    }
  },
);

test(
  'B-555-T02 with F-267: the steps show a refusal for disk space, and NERV starting again after a failed backup',
  supported,
  async () => {
    for (const [language, space, plan, backup, start] of [
      [
        'en',
        'Checking the free disk space: failed, ',
        'Checking the update plan: done, ',
        'Backing up the data: failed, ',
        'Starting the service again: done, ',
      ],
      [
        'it',
        'Controllo lo spazio libero su disco: non riuscito, ',
        'Controllo il piano di aggiornamento: fatto, ',
        'Faccio una copia dei dati: non riuscito, ',
        'Riavvio il servizio: fatto, ',
      ],
    ] as const) {
      const f = serviceFixture();
      try {
        await running(f);
        f.calls.length = 0;
        const full = screen(false);
        const refused = await update(f.host, full, { language, freeGB: () => 0 });
        assert.equal(refused.report.result?.outcome, 'refused');
        const ends = full.text().trimEnd().split('\n');
        assert.ok(ends.at(-1)!.startsWith(space), full.text());
        assert.ok(ends.at(-3)!.startsWith(plan), full.text());
        assert.equal(refused.health.at(-1), space.split(':')[0], 'the Health page shows it too');
        assert.deepEqual(f.calls, [], 'nothing was stopped');

        f.host.backup = async () => {
          throw Error('Neutral failure');
        };
        const again = screen(false);
        const { report } = await update(f.host, again, { language });
        const lines = again.text().trimEnd().split('\n');
        assert.ok(lines.at(-1)!.startsWith(start), again.text());
        assert.ok(lines.at(-3)!.startsWith(backup), again.text());
        assert.equal(report.result?.outcome, 'refused');
        assert.doesNotMatch(report.lines.join('\n'), /Nothing changed|Non è cambiato niente/);
      } finally {
        f.close();
      }
    }
  },
);
