import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.ts';
import { fakePushService, until } from './fixtures/delivery-fakes.ts';
import { makeServer } from '../src/server.ts';
import type { UpdateControl } from '../src/server-update.ts';
import type { UpdateAvailability } from '../src/update-availability.ts';
import type { AutoUpdateEvaluation, AutoUpdatePolicy } from '../src/update-policy.ts';
import {
  AutoUpdateScheduler,
  isPostponeCommand,
  localParts,
  nextApplyWindow,
  updateScheduleFile,
  zonedTime,
  type UpdateSchedulerDeps,
} from '../src/update-scheduler.ts';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const TZ = 'Europe/Rome';
const at = (iso: string) => new Date(iso);
const availability = (
  status: UpdateAvailability['status'] = 'update-available',
  availableRevision: string | null = B,
): UpdateAvailability => ({
  version: 1,
  channel: 'main',
  installedRevision: A,
  runningRevision: A,
  availableRevision,
  status,
  updateAvailable: status === 'update-available',
  restartRequired: false,
  checkedAt: '2026-11-16T19:00:00.000Z',
});
const completed = (input: { target: string; channel: string; revision?: string }): AutoUpdateEvaluation => ({
  outcome: 'completed',
  enabled: true,
  target: input.target,
  channel: 'main',
  revision: input.revision ?? null,
  reasons: [],
  recovery: [],
});

/** A scheduler over fakes: every check, evaluation and notice is recorded; the policy can change between ticks. */
function harness(
  policy: () => AutoUpdatePolicy,
  options: {
    check?: () => UpdateAvailability;
    evaluate?: (input: { target: string; channel: string; revision?: string }) => AutoUpdateEvaluation;
    newestGreen?: UpdateSchedulerDeps['newestGreen'];
    saved?: UpdateSchedulerDeps['saved'];
  } = {},
) {
  const notices: string[] = [];
  const beforeStop: string[] = [];
  const levels: string[] = [];
  const checks: string[] = [];
  const evaluations: { target: string; channel: string; revision?: string }[] = [];
  const scheduler = new AutoUpdateScheduler({
    readPolicy: policy,
    check: async (channel) => {
      checks.push(channel);
      return options.check ? options.check() : availability();
    },
    evaluate: async (input) => {
      evaluations.push(input);
      return options.evaluate ? options.evaluate(input) : completed(input);
    },
    notify: (message, options) => {
      notices.push(message);
      levels.push(options.level);
      if (options.beforeStop) beforeStop.push(message);
    },
    settings: () => ({ timeZone: TZ, language: 'en', target: 'NERV-01' }),
    newestGreen: options.newestGreen ?? (async () => ({ revision: B })),
    ...(options.saved ? { saved: options.saved } : {}),
  });
  return { scheduler, notices, levels, checks, evaluations, beforeStop };
}
const enabled: AutoUpdatePolicy = { enabled: true, channels: ['main'], targets: ['NERV-01'] };

test('the schedule is read in the configured time zone: 20:00 and 03:00 in Rome, across DST', () => {
  assert.deepEqual(localParts(at('2026-11-16T19:00:00Z'), TZ), { day: '2026-11-16', hour: 20, minute: 0 });
  assert.deepEqual(localParts(at('2026-07-01T18:30:00Z'), TZ), { day: '2026-07-01', hour: 20, minute: 30 });
  assert.equal(zonedTime('2026-11-17', 3, TZ).toISOString(), '2026-11-17T02:00:00.000Z');
  assert.equal(zonedTime('2026-07-02', 3, TZ).toISOString(), '2026-07-02T01:00:00.000Z');
  assert.equal(nextApplyWindow(at('2026-11-16T19:00:00Z'), TZ).toISOString(), '2026-11-17T02:00:00.000Z');
  // Strictly after: at 03:00 exactly the next window is the following night.
  assert.equal(nextApplyWindow(at('2026-11-17T02:00:00Z'), TZ).toISOString(), '2026-11-18T02:00:00.000Z');
  // Before 03:00 the window is the same night.
  assert.equal(nextApplyWindow(at('2026-11-17T00:30:00Z'), TZ).toISOString(), '2026-11-17T02:00:00.000Z');
  // The night the clocks go forward (29 March 2026) 03:00 CEST is 01:00 UTC.
  assert.equal(nextApplyWindow(at('2026-03-28T22:00:00Z'), TZ).toISOString(), '2026-03-29T01:00:00.000Z');
  for (const yes of ['aspetta', 'Wait!', '  wait  ', 'ASPETTA.']) assert.equal(isPostponeCommand(yes), true, yes);
  for (const no of ['wait, what time is it?', 'aspetta un attimo', 'waiting', ''])
    assert.equal(isPostponeCommand(no), false, no);
});

test('nothing runs while the policy is off, and disabling it clears an announced update', async () => {
  let policy: AutoUpdatePolicy = { enabled: false, channels: [], targets: [] };
  const h = harness(() => policy);
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T19:00:00Z')), { action: 'disabled' });
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'disabled' });
  assert.equal(h.checks.length, 0);
  assert.equal(h.notices.length, 0);
  assert.equal(h.scheduler.postpone('aspetta')?.postponed, false);
  policy = enabled;
  assert.equal((await h.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
  policy = { enabled: false, channels: [], targets: [] };
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T19:01:00Z')), { action: 'disabled' });
  assert.equal(h.scheduler.state().scheduled, undefined);
  assert.equal((await h.scheduler.tick(at('2026-11-17T02:00:00Z'))).action, 'disabled');
  assert.equal(h.evaluations.length, 0);
});

test('the 20:00 check announces the revision with its apply time once a day; "aspetta" moves it a night; 03:00 applies it', async () => {
  const h = harness(() => enabled);
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T18:59:00Z')), { action: 'idle' });
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T19:00:00Z')), {
    action: 'announced',
    revision: B,
    applyAt: '2026-11-17T02:00:00.000Z',
  });
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0]!, /Update bbbbbbb available \(main\)/);
  assert.match(h.notices[0]!, /03:00/);
  assert.match(h.notices[0]!, /unless you say "wait"/);
  // One check a day, whatever the minute.
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T19:01:00Z')), { action: 'idle' });
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T22:30:00Z')), { action: 'idle' });
  assert.equal(h.checks.length, 1);
  // Not the command: ordinary chat.
  assert.equal(h.scheduler.postpone('wait, what?', at('2026-11-16T19:05:00Z')), undefined);
  const postponed = h.scheduler.postpone('aspetta', at('2026-11-16T19:05:00Z'));
  assert.equal(postponed?.postponed, true);
  assert.match(postponed?.reply ?? '', /postponed to .*03:00/);
  assert.equal(h.scheduler.state().scheduled?.applyAt, '2026-11-18T02:00:00.000Z');
  // The first night passes without an apply.
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'idle' });
  assert.equal(h.evaluations.length, 0);
  // The next night it applies with the announced revision; the notice says so before and after.
  const applied = await h.scheduler.tick(at('2026-11-18T02:00:00Z'));
  assert.equal(applied.action, 'evaluated');
  assert.deepEqual(h.evaluations, [{ target: 'NERV-01', channel: 'main', revision: B }]);
  assert.match(h.notices[1]!, /Applying update bbbbbbb \(main\) now/);
  assert.match(h.notices[2]!, /Update bbbbbbb applied/);
  assert.equal(h.scheduler.state().scheduled, undefined);
});

test('a refusal is reported with the next try; a window missed during the day waits for the next night; a failed check is retried', async () => {
  let fail = true;
  const h = harness(() => enabled, {
    check: () => {
      if (fail) throw new Error('network down');
      return availability();
    },
    evaluate: (input) => ({ ...completed(input), outcome: 'refused', reasons: ['2 active run(s) waiting.'] }),
  });
  await assert.rejects(h.scheduler.tick(at('2026-11-16T19:00:00Z')), /network down/);
  fail = false;
  assert.equal((await h.scheduler.tick(at('2026-11-16T19:01:00Z'))).action, 'announced');
  assert.equal(h.checks.length, 2);
  const refused = await h.scheduler.tick(at('2026-11-17T02:00:00Z'));
  assert.equal(refused.action, 'evaluated');
  assert.equal(refused.action === 'evaluated' && refused.nextApplyAt, '2026-11-18T02:00:00.000Z');
  assert.match(h.notices.at(-1)!, /refused: 2 active run\(s\) waiting\. Next try .*03:00/);
  // The service was down at 03:00: at 10:00 the window has passed, but nothing applies during the day.
  assert.deepEqual(await h.scheduler.tick(at('2026-11-18T09:00:00Z')), {
    action: 'postponed',
    applyAt: '2026-11-19T02:00:00.000Z',
  });
  assert.equal(h.evaluations.length, 1);
});

test('through the server: the switch, the scheduled check, the inbox notice, "aspetta" by chat and the 03:00 evaluation share one state', async () => {
  const runtime = new Runtime(':memory:');
  const cleanups: (() => Promise<void>)[] = [];
  const token = 'c'.repeat(32);
  let control: UpdateControl | undefined;
  let saved: AutoUpdatePolicy = { enabled: false, channels: [], targets: [] };
  let checks = 0;
  const server = makeServer(runtime, token, {
    base: { id: 'NERV-01', name: 'Test base' },
    updateCheck: async () => {
      checks++;
      return availability();
    },
    readUpdatePolicy: () => saved,
    saveUpdatePolicy: (policy) => {
      saved = policy;
      return policy;
    },
    exposeUpdateControl: (c) => {
      control = c;
    },
  });
  try {
    await runtime.ready();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = (path: string, init?: RequestInit) =>
      fetch(base + path, {
        ...init,
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      });
    assert.ok(control, 'the server hands out its update control');
    // F-133 review: a subscribed phone, so notices go push first unless written just before NERV stops.
    const push = await fakePushService(201);
    cleanups.push(() => push.close());
    const { endpoint, p256dh, auth } = push.subscription;
    assert.equal(
      (
        await call('/api/push/subscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint, keys: { p256dh, auth } }),
        })
      ).status,
      201,
    );
    const scheduler = new AutoUpdateScheduler({
      readPolicy: () => control!.readPolicy(),
      check: (channel) => control!.check(channel),
      evaluate: (input) => control!.evaluate(input),
      notify: (message, options) => runtime.notice(message, options),
      settings: () => ({ timeZone: TZ, language: 'it', target: 'NERV-01' }),
      newestGreen: async () => ({ revision: B }),
    });
    runtime.setUpdatePostpone((text) => scheduler.postpone(text, at('2026-11-16T19:05:00Z')));
    // Off by default: the 20:00 tick checks nothing.
    assert.deepEqual(await scheduler.tick(at('2026-11-16T19:00:00Z')), { action: 'disabled' });
    assert.equal(checks, 0);
    // The dashboard switch: enabling with an empty selection means this base on main.
    const switched = (await (
      await call('/api/update/policy', {
        method: 'POST',
        body: JSON.stringify({ enabled: true, channels: [], targets: [] }),
      })
    ).json()) as { policy: AutoUpdatePolicy };
    assert.deepEqual(
      [switched.policy.enabled, switched.policy.channels, switched.policy.targets],
      [true, ['main'], ['NERV-01']],
    );
    assert.equal((await scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
    assert.equal(checks, 1);
    const inbox = async () => JSON.stringify(await (await call('/api/inbox')).json());
    assert.match(await inbox(), /Aggiornamento bbbbbbb disponibile \(main\)\. Lo applico .*03:00 salvo tu dica/);
    // "aspetta" by chat is answered before planning, in the owner's language, and moves the apply by a night.
    const chat = async (message: string) =>
      (await (
        await call('/api/chat', { method: 'POST', body: JSON.stringify({ message, conversation: 'dashboard' }) })
      ).json()) as { command?: boolean; reply: string; sortieId: string };
    const reply = await chat('aspetta');
    assert.equal(reply.command, true);
    assert.match(reply.reply, /Va bene, aspetto: aggiornamento bbbbbbb rimandato a .*03:00/);
    assert.equal(reply.sortieId, '');
    assert.equal(scheduler.state().scheduled?.applyAt, '2026-11-18T02:00:00.000Z');
    assert.deepEqual(await runtime.sorties(), []);
    // Nothing on the first night; the next 03:00 evaluates through the server's own path and reports the outcome.
    assert.deepEqual(await scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'idle' });
    const evaluated = await scheduler.tick(at('2026-11-18T02:00:00Z'));
    assert.equal(evaluated.action, 'evaluated');
    assert.equal(evaluated.action === 'evaluated' && evaluated.evaluation.target, 'NERV-01');
    const policy = (await (await call('/api/update/policy')).json()) as { lastAttempt?: AutoUpdateEvaluation };
    assert.equal(policy.lastAttempt?.revision, B);
    assert.match(await inbox(), /Applico l'aggiornamento bbbbbbb/);
    // F-133 review, across scheduler → runtime → nervous process → store: the announcement is pushed first, the
    // notice written just before the update stops NERV is not (Telegram sends it at once).
    const items = (await (await call('/api/inbox')).json()) as { id: string; message: string }[];
    const idOf = (pattern: RegExp) => items.find((i) => pattern.test(i.message))!.id;
    await until(async () => !!(await runtime.deliveryState(idOf(/disponibile/))).push?.sentAt);
    assert.deepEqual(Object.keys(await runtime.deliveryState(idOf(/Applico l'aggiornamento/))), []);
    // Switching off from the dashboard stops the schedule.
    await call('/api/update/policy', {
      method: 'POST',
      body: JSON.stringify({ enabled: false, channels: ['main'], targets: ['NERV-01'] }),
    });
    assert.deepEqual(await scheduler.tick(at('2026-11-18T19:00:00Z')), { action: 'disabled' });
    // B-526: the apply hour reads main again, then the evaluation re-checks it; switching off adds nothing.
    assert.equal(checks, 3);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    await runtime.close();
    for (const cleanup of cleanups) await cleanup();
  }
});

test('F-110-T02: the update schedule is validated; an apply hour inside the no-apply window is refused', async () => {
  const { validateUpdateSchedule, validateAutoUpdatePolicy, DEFAULT_UPDATE_SCHEDULE } =
    await import('../src/update-policy.ts');
  assert.deepEqual(DEFAULT_UPDATE_SCHEDULE, {
    mode: 'apply',
    checkHour: 20,
    applyHour: 3,
    quietFrom: 8,
    quietUntil: 23,
  });
  assert.deepEqual(
    validateUpdateSchedule({ mode: 'notify', checkHour: 18, applyHour: 4, quietFrom: 9, quietUntil: 22 }),
    {
      mode: 'notify',
      checkHour: 18,
      applyHour: 4,
      quietFrom: 9,
      quietUntil: 22,
    },
  );
  for (const bad of [
    { ...DEFAULT_UPDATE_SCHEDULE, mode: 'later' },
    { ...DEFAULT_UPDATE_SCHEDULE, checkHour: 24 },
    { ...DEFAULT_UPDATE_SCHEDULE, applyHour: 2.5 },
    { ...DEFAULT_UPDATE_SCHEDULE, applyHour: 12 },
    { ...DEFAULT_UPDATE_SCHEDULE, extra: true },
  ])
    assert.throws(() => validateUpdateSchedule(bad), /updatePolicy\.schedule/);
  const policy = validateAutoUpdatePolicy({
    enabled: true,
    channels: ['main'],
    targets: ['NERV-01'],
    schedule: { ...DEFAULT_UPDATE_SCHEDULE, applyHour: 4 },
  });
  assert.equal(policy.schedule?.applyHour, 4);
});

test('F-110-T02: the scheduler uses the saved check and apply hours and the no-apply window, read on every tick', async () => {
  let policy: AutoUpdatePolicy = {
    ...enabled,
    schedule: { mode: 'apply', checkHour: 18, applyHour: 4, quietFrom: 9, quietUntil: 22 },
  };
  const h = harness(() => policy);
  // 18:00 in Rome is 17:00Z in November; the apply is 04:00 local, 03:00Z.
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T16:59:00Z')), { action: 'idle' });
  assert.deepEqual(await h.scheduler.tick(at('2026-11-16T17:00:00Z')), {
    action: 'announced',
    revision: B,
    applyAt: '2026-11-17T03:00:00.000Z',
  });
  assert.match(h.notices[0]!, /04:00/);
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'idle' }, 'not at the old 03:00');
  assert.equal((await h.scheduler.tick(at('2026-11-17T03:00:00Z'))).action, 'evaluated');
  // A changed window applies at once: 21:00 local is now quiet, so a missed apply waits for the next night.
  policy = { ...enabled, schedule: { mode: 'apply', checkHour: 18, applyHour: 4, quietFrom: 6, quietUntil: 23 } };
  assert.equal((await h.scheduler.tick(at('2026-11-17T17:00:00Z'))).action, 'announced');
  assert.deepEqual(await h.scheduler.tick(at('2026-11-18T20:00:00Z')), {
    action: 'postponed',
    applyAt: '2026-11-19T03:00:00.000Z',
  });
});

test('F-110-T02: in notify-only mode the update is announced and never applied; switching to it cancels an announced apply', async () => {
  let policy: AutoUpdatePolicy = {
    ...enabled,
    schedule: { mode: 'notify', checkHour: 20, applyHour: 3, quietFrom: 8, quietUntil: 23 },
  };
  const h = harness(() => policy);
  assert.equal((await h.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'checked');
  assert.match(h.notices[0]!, /Update bbbbbbb available \(main\)\. Notify only: apply it from the dashboard/);
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'idle' });
  assert.equal(h.evaluations.length, 0, 'never applied');
  assert.equal((await h.scheduler.tick(at('2026-11-17T19:00:00Z'))).action, 'checked');
  assert.equal(h.notices.length, 1, 'the same revision is announced once');
  // From apply to notify after an announcement: the announced apply is cancelled, with a notice.
  policy = { ...enabled };
  const h2 = harness(() => policy, { check: () => availability('update-available', 'c'.repeat(40)) });
  assert.equal((await h2.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
  policy = { ...enabled, schedule: { mode: 'notify', checkHour: 20, applyHour: 3, quietFrom: 8, quietUntil: 23 } };
  assert.deepEqual(await h2.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'idle' });
  assert.equal(h2.evaluations.length, 0);
  assert.match(h2.notices.at(-1)!, /Update ccccccc will not be applied automatically \(notify only\)/);
  assert.equal(h2.scheduler.state().scheduled, undefined);
});

test('F-110-T02: through the server, the dashboard switch keeps the saved schedule and a new schedule is used live', async () => {
  const runtime = new Runtime(':memory:');
  const token = 'c'.repeat(32);
  let control: UpdateControl | undefined;
  let saved: AutoUpdatePolicy = { enabled: false, channels: [], targets: [] };
  const server = makeServer(runtime, token, {
    base: { id: 'NERV-01', name: 'Test base' },
    updateCheck: async () => availability(),
    readUpdatePolicy: () => saved,
    saveUpdatePolicy: (policy) => {
      saved = policy;
      return policy;
    },
    exposeUpdateControl: (c) => {
      control = c;
    },
  });
  try {
    await runtime.ready();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const post = async (body: unknown) =>
      fetch(base + '/api/update/policy', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    const schedule = { mode: 'apply', checkHour: 18, applyHour: 4, quietFrom: 9, quietUntil: 22 };
    assert.equal((await post({ enabled: false, channels: [], targets: [], schedule })).status, 200);
    // The dashboard switch sends no schedule: the saved one stays.
    assert.equal((await post({ enabled: true, channels: [], targets: [] })).status, 200);
    assert.deepEqual(saved.schedule, schedule);
    const bad = await post({ enabled: true, channels: [], targets: [], schedule: { ...schedule, applyHour: 12 } });
    assert.equal(bad.status, 400);
    const scheduler = new AutoUpdateScheduler({
      readPolicy: () => control!.readPolicy(),
      check: (channel) => control!.check(channel),
      evaluate: (input) => control!.evaluate(input),
      notify: (message, options) => runtime.notice(message, options),
      settings: () => ({ timeZone: TZ, language: 'en', target: 'NERV-01' }),
      newestGreen: async () => ({ revision: B }),
    });
    assert.deepEqual(await scheduler.tick(at('2026-11-16T17:00:00Z')), {
      action: 'announced',
      revision: B,
      applyAt: '2026-11-17T03:00:00.000Z',
    });
  } finally {
    server.close();
    await runtime.close();
  }
});

test('F-102-T03: resultText reports applied (with restart & after-start health check), refused (with next try), and failed (with recovery)', async () => {
  const { resultText } = await import('../src/update-scheduler.ts');
  const scheduled = { revision: B, channel: 'main' as const, applyAt: '2026-11-17T02:00:00.000Z' };
  const baseReceipt = {
    digest: 'd'.repeat(64),
    resource: 'service',
    fence: 1,
    nonce: 'n1',
    pid: 1234,
    identity: 'test',
    state: 'completed' as const,
    steps: ['backup', 'fetch', 'checkout', 'build', 'restart', 'health'],
    health: {
      ok: true,
      checkedAt: '2026-11-17T02:00:05.000Z',
      commit: B,
      baseId: 'NERV-01',
      database: 'ok',
      nervous: true,
      brain: true,
      failures: [],
      waitedMs: 0,
    },
  };

  const enOk = resultText(
    {
      outcome: 'completed',
      enabled: true,
      target: 'NERV-01',
      channel: 'main',
      revision: B,
      reasons: [],
      recovery: [],
      receipt: baseReceipt,
    },
    scheduled,
    undefined,
    TZ,
    'en',
  );
  assert.match(enOk, /Update bbbbbbb applied: restarted, after-start health check OK \(bbbbbbb\)/);

  const itOk = resultText(
    {
      outcome: 'completed',
      enabled: true,
      target: 'NERV-01',
      channel: 'main',
      revision: B,
      reasons: [],
      recovery: [],
      receipt: baseReceipt,
    },
    scheduled,
    undefined,
    TZ,
    'it',
  );
  assert.match(itOk, /Aggiornamento bbbbbbb applicato: riavvio eseguito, verifica dopo avvio OK \(bbbbbbb\)/);

  const enRefused = resultText(
    {
      outcome: 'refused',
      enabled: true,
      target: 'NERV-01',
      channel: 'main',
      revision: B,
      reasons: ['1 active run(s) in progress.'],
      recovery: [],
    },
    scheduled,
    '2026-11-18T02:00:00.000Z',
    TZ,
    'en',
  );
  assert.match(enRefused, /Update bbbbbbb refused: 1 active run\(s\) in progress\. Next try/);

  const enFailed = resultText(
    {
      outcome: 'uncertain',
      enabled: true,
      target: 'NERV-01',
      channel: 'main',
      revision: B,
      reasons: ["Lifecycle update ended in state 'failed'."],
      recovery: ['Inspect nerv nodes lifecycle-status.'],
      receipt: {
        ...baseReceipt,
        state: 'uncertain' as const,
        health: { ...baseReceipt.health, ok: false, failures: ['brain down'] },
        restoredBackup: { digest: 'e'.repeat(64), schema: 1, revision: A },
      },
    },
    scheduled,
    undefined,
    TZ,
    'en',
  );
  assert.match(enFailed, /Update bbbbbbb failed:/);
  assert.match(enFailed, /After-start health check failed: brain down\./);
  assert.match(enFailed, /Restored backup aaaaaaa\./);
  assert.match(enFailed, /Recovery: Inspect nerv nodes lifecycle-status\./);
});

test('F-133 review: the notices written just before an update stops NERV are marked beforeStop (Telegram at once)', async () => {
  const h = harness(() => enabled, { evaluate: (input) => ({ ...completed(input), outcome: 'started' }) });
  assert.equal((await h.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
  assert.equal((await h.scheduler.tick(at('2026-11-17T02:00:00Z'))).action, 'evaluated');
  assert.equal(h.notices.length, 3, 'announce, applying, started');
  assert.deepEqual(h.beforeStop, h.notices.slice(1), 'applying and started skip push first; the announcement does not');
  assert.match(h.beforeStop[1]!, /started: NERV stops/);
});

const C = 'c'.repeat(40);

/** A scratch data home: each `start` is a new service process over the same saved schedule. */
function scratch(options: Parameters<typeof harness>[1] = {}, policy: () => AutoUpdatePolicy = () => enabled) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-update-schedule-'));
  const file = join(home, 'update-schedule.json');
  return {
    file,
    start: () => harness(policy, { ...options, saved: updateScheduleFile(file) }),
    remove: () => rmSync(home, { recursive: true, force: true }),
  };
}

test('B-526: an announced update survives a restart before its apply hour, and the day is not checked twice', async () => {
  const s = scratch();
  try {
    const before = s.start();
    assert.equal((await before.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
    // Restarted the same evening: nothing is checked or announced again.
    const evening = s.start();
    assert.deepEqual(await evening.scheduler.tick(at('2026-11-16T21:50:00Z')), { action: 'idle' });
    assert.equal(evening.checks.length, 0);
    // Restarted after midnight, before the apply hour: the announced time still holds.
    const night = s.start();
    assert.deepEqual(await night.scheduler.tick(at('2026-11-16T23:07:00Z')), { action: 'idle' });
    assert.equal((await night.scheduler.tick(at('2026-11-17T02:00:00Z'))).action, 'evaluated');
    assert.deepEqual(night.evaluations, [{ target: 'NERV-01', channel: 'main', revision: B }]);
    // The apply restarts NERV: the new process does not apply it a second time.
    const after = s.start();
    assert.deepEqual(await after.scheduler.tick(at('2026-11-17T02:02:00Z')), { action: 'idle' });
    assert.equal(after.evaluations.length, 0);
  } finally {
    s.remove();
  }
});

test('B-526: "wait" holds across a restart and stops the late PRs too; two waits are not shortened by the next check', async () => {
  let main = B;
  const s = scratch({
    check: () => availability('update-available', main),
    newestGreen: async () => ({ revision: main }),
  });
  try {
    const before = s.start();
    assert.equal((await before.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
    assert.equal(before.scheduler.postpone('wait', at('2026-11-16T19:05:00Z'))?.postponed, true);
    assert.equal(before.scheduler.postpone('wait', at('2026-11-16T19:06:00Z'))?.postponed, true);
    main = C; // a PR lands after the check
    const night = s.start();
    assert.deepEqual(await night.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'idle' });
    // The next evening's check announces the newer revision, still for the night the owner chose.
    const next = await night.scheduler.tick(at('2026-11-17T19:00:00Z'));
    assert.deepEqual(next, { action: 'announced', revision: C, applyAt: '2026-11-19T02:00:00.000Z' });
    assert.deepEqual(await night.scheduler.tick(at('2026-11-18T02:00:00Z')), { action: 'idle' });
    assert.equal(night.evaluations.length, 0);
    assert.equal((await night.scheduler.tick(at('2026-11-19T02:00:00Z'))).action, 'evaluated');
  } finally {
    s.remove();
  }
});

test('B-526: a "wait" that arrives while the apply hour reads main and its CI stops the update', async () => {
  let said: boolean | undefined;
  const h = harness(() => enabled, {
    newestGreen: async () => {
      said = h.scheduler.postpone('wait', at('2026-11-17T02:00:01Z'))?.postponed;
      return { revision: C };
    },
  });
  await h.scheduler.tick(at('2026-11-16T19:00:00Z'));
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:00:00Z')), {
    action: 'postponed',
    applyAt: '2026-11-18T02:00:00.000Z',
  });
  assert.equal(said, true);
  assert.equal(h.evaluations.length, 0);
  assert.equal(h.notices.length, 1, 'only the announcement');
});

test('B-526: the apply hour takes PRs merged after the check, at the newest green main, and says so', async () => {
  let main = B;
  const asked: string[] = [];
  const h = harness(() => enabled, {
    check: () => availability('update-available', main),
    newestGreen: async (installed) => {
      asked.push(installed);
      return { revision: C };
    },
  });
  assert.equal((await h.scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
  assert.match(h.notices[0]!, /PRs merged before then go in too/);
  main = 'd'.repeat(40); // two more PRs: CI is green for the first (C) and still runs for the second (D)
  assert.equal((await h.scheduler.tick(at('2026-11-17T02:00:00Z'))).action, 'evaluated');
  assert.deepEqual(asked, [A], 'newer than the installed revision');
  assert.deepEqual(h.evaluations, [{ target: 'NERV-01', channel: 'main', revision: C }]);
  assert.match(h.notices[1]!, /Applying update ccccccc \(main\) now/);
  assert.match(h.notices[2]!, /Update ccccccc applied/);
});

test('B-526: without a green CI on main nothing is installed, the announced revision included, and the owner is told', async () => {
  for (const reason of [
    'CI on main is not green for any newer revision.',
    'CI on main could not be read (HTTP 403).',
  ]) {
    const s = scratch({ newestGreen: async () => ({ reason }) });
    try {
      const h = s.start();
      await h.scheduler.tick(at('2026-11-16T19:00:00Z'));
      const r = await h.scheduler.tick(at('2026-11-17T02:00:00Z'));
      assert.equal(r.action === 'evaluated' && r.evaluation.outcome, 'refused');
      assert.equal(h.evaluations.length, 0);
      assert.equal(h.notices.length, 2, 'announced, refused; never "applying"');
      assert.ok(h.notices[1]!.includes(reason));
      assert.match(h.notices[1]!, /Next try .*03:00/);
      // The next try survives a restart as well.
      assert.equal(s.start().scheduler.state().scheduled?.applyAt, '2026-11-18T02:00:00.000Z');
    } finally {
      s.remove();
    }
  }
});

test('B-526: an announced update that a manual update already installed is dropped', async () => {
  let status: UpdateAvailability['status'] = 'update-available';
  const h = harness(() => enabled, {
    check: () => availability(status),
    newestGreen: async () => assert.fail('nothing newer to look for'),
  });
  await h.scheduler.tick(at('2026-11-16T19:00:00Z'));
  status = 'up-to-date';
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:00:00Z')), { action: 'checked', status: 'up-to-date' });
  assert.equal(h.scheduler.state().scheduled, undefined);
  assert.equal(h.evaluations.length, 0);
});

test('B-526: an unreadable saved schedule counts as none', () => {
  const s = scratch();
  try {
    const good = { revision: B, channel: 'main', applyAt: '2026-11-17T02:00:00.000Z' };
    for (const bad of [
      'not json',
      '[]',
      JSON.stringify({ scheduled: { ...good, revision: 'main; rm' } }),
      JSON.stringify({ scheduled: { ...good, channel: 'beta' } }),
      JSON.stringify({ scheduled: { ...good, applyAt: 'soon' } }),
    ]) {
      writeFileSync(s.file, bad);
      assert.equal(s.start().scheduler.state().scheduled, undefined, bad);
    }
    updateScheduleFile(s.file).save({ scheduled: { ...good, channel: 'main' }, lastCheckDay: '2026-11-16' });
    assert.deepEqual(JSON.parse(readFileSync(s.file, 'utf8')), { scheduled: good, lastCheckDay: '2026-11-16' });
    assert.deepEqual(s.start().scheduler.state(), { scheduled: good, lastCheckDay: '2026-11-16' });
  } finally {
    s.remove();
  }
});

test('B-526: a notice that fails at the apply hour does not lose the update; the next minute tries again', async () => {
  let fail = false;
  const evaluated: (string | undefined)[] = [];
  const scheduler = new AutoUpdateScheduler({
    readPolicy: () => enabled,
    check: async () => availability(),
    evaluate: async (input) => {
      evaluated.push(input.revision);
      return completed(input);
    },
    notify: () => {
      if (fail) throw new Error('Process queue is full.');
    },
    settings: () => ({ timeZone: TZ, language: 'en', target: 'NERV-01' }),
    newestGreen: async () => ({ revision: B }),
  });
  await scheduler.tick(at('2026-11-16T19:00:00Z'));
  fail = true;
  await assert.rejects(scheduler.tick(at('2026-11-17T02:00:00Z')), /queue is full/);
  fail = false;
  assert.equal((await scheduler.tick(at('2026-11-17T02:01:00Z'))).action, 'evaluated');
  assert.deepEqual(evaluated, [B]);
});

test('B-526 review: an apply hour missed while NERV was down moves to the next night after a restart, and the owner is told', async () => {
  const s = scratch();
  try {
    assert.equal((await s.start().scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
    // Down over 03:00, back at 10:00.
    const day = s.start();
    const moved = { action: 'postponed', applyAt: '2026-11-18T02:00:00.000Z' };
    assert.deepEqual(await day.scheduler.tick(at('2026-11-17T09:00:00Z')), moved);
    assert.equal(day.notices.length, 1);
    assert.match(day.notices[0]!, /Update bbbbbbb .*18 Nov.*03:00.*"wait"/);
    assert.deepEqual(await day.scheduler.tick(at('2026-11-17T09:01:00Z')), { action: 'idle' });
    assert.equal(day.notices.length, 1, 'told once');
    assert.equal(s.start().scheduler.state().scheduled?.applyAt, moved.applyAt);
  } finally {
    s.remove();
  }
});

test('B-526 review: a saved schedule past a short grace never applies at once; it moves to the next apply hour with time to say "wait"', async () => {
  const s = scratch();
  try {
    assert.equal((await s.start().scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
    // Back days later at 23:30, outside the no-apply window: the next 03:00 is announced, nothing is installed.
    const night = s.start();
    assert.deepEqual(await night.scheduler.tick(at('2026-11-20T22:30:00Z')), {
      action: 'postponed',
      applyAt: '2026-11-21T02:00:00.000Z',
    });
    assert.equal(night.evaluations.length, 0);
    assert.match(night.notices[0]!, /Update bbbbbbb .*21 Nov.*03:00.*"wait"/);
    assert.deepEqual(night.levels, ['important'], 'F-249-T02: moved, the owner can still say "wait"');
    assert.equal(night.scheduler.postpone('wait', at('2026-11-20T22:31:00Z'))?.postponed, true);
    assert.equal(night.scheduler.state().scheduled?.applyAt, '2026-11-22T02:00:00.000Z');
  } finally {
    s.remove();
  }
  // A restart that takes a few minutes over the apply hour still applies that night.
  const short = scratch();
  try {
    await short.start().scheduler.tick(at('2026-11-16T19:00:00Z'));
    const back = short.start();
    assert.equal((await back.scheduler.tick(at('2026-11-17T02:05:00Z'))).action, 'evaluated');
    assert.deepEqual(back.levels, ['debug', 'info'], 'F-249-T02: applying, then applied');
  } finally {
    short.remove();
  }
});

test('B-526 review: a saved apply time too far ahead is stale and moves to the next apply hour; nights the owner chose with "wait" are kept', async () => {
  const s = scratch();
  try {
    // Saved while the clock was a year ahead.
    updateScheduleFile(s.file).save({
      scheduled: { revision: B, channel: 'main', applyAt: '2027-11-17T02:00:00.000Z' },
      lastCheckDay: '2026-11-16',
    });
    const h = s.start();
    assert.deepEqual(await h.scheduler.tick(at('2026-11-16T21:00:00Z')), {
      action: 'postponed',
      applyAt: '2026-11-17T02:00:00.000Z',
    });
    assert.match(h.notices[0]!, /Update bbbbbbb .*17 Nov.*03:00.*"wait"/);
    for (let i = 0; i < 4; i++) h.scheduler.postpone('wait', at('2026-11-16T21:01:00Z'));
    const restarted = s.start();
    assert.deepEqual(await restarted.scheduler.tick(at('2026-11-16T21:02:00Z')), { action: 'idle' });
    assert.equal(restarted.scheduler.state().scheduled?.applyAt, '2026-11-21T02:00:00.000Z');
  } finally {
    s.remove();
  }
});

test('B-526 review: when the schedule cannot be saved at the apply hour nothing is installed and the owner is told once', async () => {
  let full = false;
  const h = harness(() => enabled, {
    saved: {
      load: () => ({}),
      save: () => {
        if (full) throw new Error('ENOSPC: no space left on device');
      },
    },
  });
  await h.scheduler.tick(at('2026-11-16T19:00:00Z'));
  full = true;
  for (const minute of ['00', '01', '02'])
    await assert.rejects(h.scheduler.tick(at(`2026-11-17T02:${minute}:00Z`)), /ENOSPC/);
  assert.equal(h.evaluations.length, 0);
  assert.equal(h.notices.length, 2, 'the announcement and one failure; never "applying"');
  assert.deepEqual(h.levels, ['important', 'important'], 'F-249-T02: once per problem, not at each retry');
  assert.match(h.notices[1]!, /Update bbbbbbb .*could not be saved.*ENOSPC/);
  assert.equal(h.checks.length, 1, 'main is not read again while the file cannot be written');
  full = false;
  assert.equal((await h.scheduler.tick(at('2026-11-17T02:03:00Z'))).action, 'evaluated');
});

test('B-526-T03: a manual update that spans the apply hour gives no "was not applied" notice', async () => {
  const D = 'd'.repeat(40);
  let main = availability();
  const s = scratch({ check: () => main });
  const announce = async () => {
    rmSync(s.file, { force: true });
    main = availability();
    assert.equal((await s.start().scheduler.tick(at('2026-11-16T19:00:00Z'))).action, 'announced');
  };
  try {
    // Installed by hand, nothing newer on main; NERV is back 20 minutes after the apply hour.
    await announce();
    main = { ...availability('up-to-date', C), installedRevision: C };
    const back = s.start();
    assert.deepEqual(await back.scheduler.tick(at('2026-11-17T02:20:00Z')), {
      action: 'checked',
      status: 'up-to-date',
    });
    assert.deepEqual(back.notices, []);
    assert.equal(s.start().scheduler.state().scheduled, undefined);

    // Installed by hand, then main moved on: the newer revision is announced, not the installed one.
    await announce();
    main = { ...availability('update-available', D), installedRevision: C };
    const moved = s.start();
    const applyAt = '2026-11-18T02:00:00.000Z';
    assert.deepEqual(await moved.scheduler.tick(at('2026-11-17T02:20:00Z')), {
      action: 'announced',
      revision: D,
      applyAt,
    });
    assert.equal(moved.notices.length, 1);
    assert.match(moved.notices[0]!, /Update ddddddd available .*"wait"/);
    assert.equal(s.start().scheduler.state().scheduled?.revision, D);
  } finally {
    s.remove();
  }
});

test('B-526-T03: when main cannot be read after a missed apply hour, the update still moves and the owner is told', async () => {
  let down = false;
  const s = scratch({
    check: () => {
      if (down) throw new Error('network down');
      return availability();
    },
  });
  try {
    await s.start().scheduler.tick(at('2026-11-16T19:00:00Z'));
    down = true;
    const h = s.start();
    assert.deepEqual(await h.scheduler.tick(at('2026-11-17T02:20:00Z')), {
      action: 'postponed',
      applyAt: '2026-11-18T02:00:00.000Z',
    });
    assert.match(h.notices[0]!, /Update bbbbbbb was not applied at its planned time/);
  } finally {
    s.remove();
  }
});

test('B-526-T03: a "wait" said while main is read after a missed apply hour wins', async () => {
  let missed = false;
  const h = harness(() => enabled, {
    check: () => {
      if (missed) h.scheduler.postpone('wait', at('2026-11-17T09:00:00Z'));
      return availability();
    },
  });
  await h.scheduler.tick(at('2026-11-16T19:00:00Z'));
  missed = true;
  const applyAt = '2026-11-18T02:00:00.000Z';
  assert.deepEqual(await h.scheduler.tick(at('2026-11-17T09:00:00Z')), { action: 'postponed', applyAt });
  assert.equal(h.notices.length, 1, 'the reply to "wait" gives the new time');
});

test('B-526-T04: when the evening check cannot save its schedule the owner is told once and main is not read until it can', async () => {
  let full = true;
  const h = harness(() => enabled, {
    saved: {
      load: () => ({}),
      save: () => {
        if (full) throw new Error('ENOSPC: no space left on device');
      },
    },
  });
  for (const minute of ['00', '01', '02'])
    await assert.rejects(h.scheduler.tick(at(`2026-11-16T19:${minute}:00Z`)), /ENOSPC/);
  assert.equal(h.checks.length, 0);
  assert.equal(h.notices.length, 1);
  assert.deepEqual(h.levels, ['important']);
  assert.match(h.notices[0]!, /could not be saved.*ENOSPC/);
  full = false;
  assert.equal((await h.scheduler.tick(at('2026-11-16T19:03:00Z'))).action, 'announced');
  assert.equal(h.checks.length, 1);
});
