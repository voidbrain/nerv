// F-154-T08: Misato's step by the owner's own Claude subscription. A stand-in program only, never the real one.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ClaudeSubscription, claudeProgram, type SubscriptionOptions } from '../src/claude-subscription.ts';
import { UsageStore, type UsageObservation } from '../src/model-usage.ts';
import { validateModels } from '../src/model.ts';
import { parseRoleSet, planModels } from '../src/model-setup.ts';
import { notHere, plannedOn, subscriptionState } from '../src/subscription-config.ts';
import { askSubscription, subscriptionHeld } from '../src/subscription-route.ts';
import type { AllowanceSnapshot } from '../src/usage-allowance.ts';
import { standInClaude } from './fixtures/stand-in-claude.ts';
import { DatabaseSync } from 'node:sqlite';

/** The stand-in is a script with a first line for a shell, and NERV does not offer this way on Windows. */
const HERE = { skip: process.platform === 'win32' && 'no Claude subscription on Windows yet' };
const WORDS = { system: 'The rules.', prompt: '{"request":"invented question"}' };

function runner(t: TestContext, options: SubscriptionOptions = {}) {
  const program = standInClaude();
  const claude = new ClaudeSubscription({ bin: program.bin, stopGraceMs: 500, ...options });
  t.after(async () => {
    await claude.close();
    program.remove();
  });
  const settings = { folder: join(program.folder, 'work'), model: 'claude-opus-5-6' };
  const ask = (words: { system?: string; prompt: string } = WORDS, more: object = {}) =>
    claude.ask(words, { ...settings, ...more }, { timeoutMs: 5000 });
  return { program, claude, settings, ask };
}
const trouble = (is: string) => (e: Error) => (e as unknown as { trouble?: string }).trouble === is;
async function until(is: () => boolean) {
  for (let i = 0; i < 200 && !is(); i++) await new Promise((done) => setTimeout(done, 25));
  assert.ok(is(), 'it did not happen in five seconds');
}

test('one program stays between questions, and its conversation is emptied after each', HERE, async (t) => {
  const { program, claude, ask } = runner(t);
  assert.equal((await ask()).text, '{"reply":"From the subscription."}');
  await until(() => program.heard().length === 3);
  assert.equal((await ask({ prompt: '{"request":"second"}' })).model, 'claude-opus-5-6');
  await until(() => program.heard().length === 5);
  assert.equal(program.starts(), 1);
  assert.deepEqual(
    program.heard().map((h) => (h === '/clear' ? h : /second|invented/.exec(h)![0])),
    ['/clear', 'invented', '/clear', 'second', '/clear'],
  );
  await claude.close();
  assert.deepEqual(program.running(), []);
});

test('it starts without tools, settings or servers, and no key of NERV reaches it', HERE, async (t) => {
  const secret = 'invented-secret';
  const names = [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'GH_TOKEN',
  ];
  const env = { ...process.env, ...Object.fromEntries(names.map((n) => [n, secret])), CLAUDE_CODE_USE_BEDROCK: '1' };
  const { program, settings, ask } = runner(t, { env });
  await ask();
  const [first] = program.log();
  assert.ok(!JSON.stringify(first).includes(secret));
  assert.equal(first!.env!.CLAUDE_CODE_USE_BEDROCK, undefined);
  for (const flag of [
    '--tools=',
    '--strict-mcp-config',
    '--setting-sources=',
    '--safe-mode',
    '--no-session-persistence',
  ])
    assert.ok(first!.start!.includes(flag), flag);
  assert.ok(!first!.start!.some((a) => a.startsWith('--bare') || a.includes('dangerously')));
  assert.ok(first!.cwd!.endsWith(settings.folder.split('/').slice(-2).join('/')));
});

test('a message is never a command of the program, nor names a file to attach', HERE, async (t) => {
  const { program, ask } = runner(t);
  await ask({ system: '/clear', prompt: '{"request":"/usage @/etc/hosts"}' });
  const said = program.heard()[1]!;
  assert.ok(said.startsWith('<rules>'));
  assert.ok(!said.includes('@'));
  assert.ok(said.includes('\\u0040/etc/hosts'));
});

for (const [name, mode] of Object.entries({
  'a tool': { init: { tools: ['Bash'] } },
  'an MCP server': { init: { mcp_servers: [{ name: 'x' }] } },
  'a plugin': { init: { plugins: [{ name: 'x', path: '/somewhere' }] } },
  'an API key': { init: { apiKeySource: 'ANTHROPIC_API_KEY' } },
  'no word of its key': { init: { apiKeySource: null } },
  'a hook': { hook: true },
  'a conversation that is not emptied': { keeps: true },
}))
  test(`with ${name} the question is not sent and the program ends`, HERE, async (t) => {
    const { program, ask } = runner(t);
    program.behaves(mode);
    await assert.rejects(ask(), trouble('not-clean'));
    assert.deepEqual(program.heard(), ['/clear']);
    assert.deepEqual(program.running(), []);
    assert.equal(program.starts(), 1);
  });

test('after a crash it is started once more, and no further', HERE, async (t) => {
  const { program, ask } = runner(t);
  program.behaves({ crash: 'once' });
  assert.match((await ask()).text, /subscription/);
  assert.equal(program.starts(), 2);
  program.behaves({ crash: true });
  await assert.rejects(ask(), trouble('stopped'));
  assert.ok(program.starts() <= 4);
  assert.deepEqual(program.running(), []);
});

test('a limit, a missing sign-in and an old or missing program each have their own reason', HERE, async (t) => {
  const { program, ask } = runner(t);
  program.behaves({ limit: { status: 'rejected', resetsAt: 4_000_000_000 }, error: 'You have hit your limit' });
  await assert.rejects(ask(), (e: Error & { until?: number }) => trouble('limit')(e) && e.until === 4e12);
  program.behaves({ error: 'Not logged in · Please run /login' });
  await assert.rejects(ask(), trouble('signed-out'));
  program.behaves({ oldProgram: true });
  await assert.rejects(ask(), trouble('outdated'));
  await assert.rejects(runner(t, { bin: '/nowhere/claude' }).ask(), trouble('missing'));
});

for (const [name, paid] of Object.entries({
  'it is in use': { isUsingOverage: true },
  'in the newer words': { overageInUse: true },
  'as the kind of limit': { rateLimitType: 'overage' },
}))
  test(`at the first sign of paid extra (${name}) the question is stopped, and no other is asked`, HERE, async (t) => {
    const { program, ask } = runner(t);
    program.behaves({ limit: { status: 'allowed', resetsAt: 4_000_000_000, ...paid }, waitMs: 3000 });
    const started = performance.now();
    await assert.rejects(ask(), trouble('paid-extra'));
    assert.ok(performance.now() - started < 2500, 'it did not wait for the answer');
    assert.deepEqual(program.running(), []);
    await assert.rejects(ask(), trouble('paid-extra'));
    assert.equal(program.heard().filter((h) => h !== '/clear').length, 1);
  });

const LATER = '2099-01-01T08:00:00+00:00';
for (const [name, usage, refused] of [
  ['five hours at 90%', { five_hour: { utilization: 90, resets_at: LATER } }, true],
  ['a used-up week', { seven_day: { utilization: 100, resets_at: LATER } }, true],
  ["a used-up week of the question's model", { seven_day_opus: { utilization: 100, resets_at: LATER } }, true],
  ['the same, by its name', { model_scoped: [{ display_name: 'Opus', utilization: 100, resets_at: LATER }] }, true],
  ['a used-up week of another model', { seven_day_sonnet: { utilization: 100, resets_at: LATER } }, false],
  ['room left', { five_hour: { utilization: 89, resets_at: LATER }, seven_day: { utilization: 99 } }, false],
] as const)
  test(`the program's own numbers count before a question goes: ${name}`, HERE, async (t) => {
    const { program, ask } = runner(t);
    program.behaves({ usage });
    if (refused)
      await assert.rejects(
        ask(),
        (e: Error & { until?: number }) => trouble('limit')(e) && e.until === Date.parse(LATER),
      );
    else await ask();
    assert.equal(program.log().filter((l) => l.request?.subtype === 'get_usage').length, 1);
    assert.equal(program.heard().filter((h) => h !== '/clear').length, refused ? 0 : 1);
  });

test('a program that does not tell its numbers is asked all the same', HERE, async (t) => {
  const { program, ask } = runner(t, { usageMs: 50 });
  program.behaves({ usage: 'silent' });
  assert.match((await ask()).text, /subscription/);
});

test(
  'a question that waited too long, or was stopped while it waited, is never sent and ends nothing',
  HERE,
  async (t) => {
    const { program, claude, settings, ask } = runner(t);
    program.behaves({ waitMs: 500 });
    const stop = new AbortController();
    const first = ask();
    const late = claude.ask({ prompt: 'late' }, settings, { timeoutMs: 200 });
    const stopped = claude.ask({ prompt: 'stopped' }, settings, { timeoutMs: 5000, signal: stop.signal });
    stop.abort();
    await Promise.all([first, assert.rejects(late, trouble('slow')), assert.rejects(stopped)]);
    await ask();
    assert.equal(program.starts(), 1);
    assert.ok(!program.heard().some((h) => /late|stopped/.test(h)));
  },
);

test(
  'a program that never gets ready is given up in the time of the question, or when it is stopped',
  HERE,
  async (t) => {
    const { program, claude, settings } = runner(t);
    program.behaves({ neverReady: true });
    const started = performance.now();
    await assert.rejects(claude.ask(WORDS, settings, { timeoutMs: 700 }), trouble('slow'));
    const stop = new AbortController();
    const asked = claude.ask(WORDS, settings, { timeoutMs: 5000, signal: stop.signal });
    await until(() => program.heard().length === 2);
    stop.abort();
    await assert.rejects(asked, /aborted/);
    assert.ok(performance.now() - started < 4000);
    assert.deepEqual(program.running(), []);
  },
);

test('a helper that the program leaves behind does not hold the next question', HERE, async (t) => {
  const { program, claude, settings, ask } = runner(t);
  program.behaves({ helper: true, silent: true });
  const started = performance.now();
  await assert.rejects(claude.ask(WORDS, settings, { timeoutMs: 700 }), trouble('slow'));
  program.behaves({});
  await ask();
  assert.ok(performance.now() - started < 3500);
});

test('never two programs: questions wait for each other, and a changed model ends the first', HERE, async (t) => {
  const { program, ask } = runner(t);
  program.behaves({ waitMs: 30 });
  await Promise.all([ask(), ask(), ask(WORDS, { model: 'claude-haiku-5-5' })]);
  assert.equal(program.starts(), 2);
  const order = program.log().flatMap((l) => (l.start ? ['start'] : l.end ? ['end'] : []));
  assert.deepEqual(order.slice(0, 3), ['start', 'end', 'start']);
});

test('it ends when idle, and after a turn that NERV did not ask for', HERE, async (t) => {
  const { program, ask } = runner(t, { idleMs: 60 });
  await ask();
  await until(() => program.running().length === 0);
  const other = runner(t);
  other.program.behaves({ uninvited: true });
  await other.ask();
  await until(() => other.program.running().length === 0);
});

test('a question that is stopped, or takes too long, ends the program', HERE, async (t) => {
  const { program, claude, settings } = runner(t);
  program.behaves({ silent: true });
  const stop = new AbortController();
  const asked = claude.ask(WORDS, settings, { timeoutMs: 5000, signal: stop.signal });
  await until(() => program.heard().length === 2);
  stop.abort();
  await assert.rejects(asked, /aborted/);
  assert.deepEqual(program.running(), []);
  await assert.rejects(claude.ask(WORDS, settings, { timeoutMs: 400 }), trouble('slow'));
  assert.deepEqual(program.running(), []);
});

test('on Windows the program is not looked for, so this way is not offered there', () => {
  assert.equal(claudeProgram({ NERV_TEST_CLAUDE: 'stand-in' }, 'win32'), undefined);
  assert.equal(claudeProgram({ NERV_TEST_CLAUDE: 'stand-in' }, 'darwin'), 'stand-in');
});

test('on Windows it cannot be turned on, and a list of models says so', () => {
  assert.match(notHere({ subscription: { enabled: true } }, 'win32')!, /not available on Windows/);
  assert.equal(notHere({ subscription: { enabled: false } }, 'win32'), undefined, 'off is always possible');
  assert.equal(notHere({ subscription: { enabled: true } }, 'darwin'), undefined);
  assert.deepEqual(subscriptionState({}, 'win32'), { enabled: false, notHere: 'windows' });
  assert.deepEqual(subscriptionState({ subscription: { enabled: true } }, 'linux'), { enabled: true });
});

test('a test never finds the real program', () => {
  assert.equal(claudeProgram({ PATH: '/usr/local/bin', HOME: process.env.HOME }), undefined);
});

const NOW = Date.parse('2026-12-28T12:00:00Z');
const read = (five: number, week: number): AllowanceSnapshot[] => [
  {
    provider: 'claude',
    observedAt: '2026-12-28T11:50:00Z',
    buckets: [
      { bucket: 'five_hour', usedPercent: five, windowMinutes: 300, resetsAt: '2026-12-28T14:00:00Z' },
      { bucket: 'seven_day', usedPercent: week, windowMinutes: 10_080, resetsAt: '2026-12-31T08:00:00Z' },
    ],
  },
];

test("the queues' limit holds the questions too, and so does a used-up week", () => {
  assert.equal(subscriptionHeld(read(89, 99), NOW), undefined);
  assert.equal(subscriptionHeld([], NOW), undefined);
  assert.deepEqual(subscriptionHeld(read(90, 10), NOW), { until: Date.parse('2026-12-28T14:00:00Z') });
  assert.deepEqual(subscriptionHeld(read(1, 100), NOW), { until: Date.parse('2026-12-31T08:00:00Z') });
});

test('off, another base and a held window are told in plain words, and nothing starts', async (t) => {
  const { program, claude } = runner(t);
  const on = { subscription: { enabled: true } };
  const ask = (c: object) =>
    askSubscription(claude, {
      ...{ ask: WORDS, models: on, home: program.folder, language: 'it' as const, timeZone: 'Europe/Rome' },
      ...{ timeoutMs: 5000, peer: false, readings: () => [], on: 'darwin' as const },
      ...c,
    });
  await assert.rejects(ask({ models: {} }), /abbonamento Claude è spento/);
  await assert.rejects(ask({ peer: true, language: 'en' }), /only for questions asked on this base/);
  const soon = new Date(Date.now() + 3_600_000).toISOString();
  const full = [{ ...read(95, 1)[0]!, observedAt: new Date().toISOString() }];
  full[0]!.buckets[0]!.resetsAt = soon;
  await assert.rejects(ask({ readings: () => full }), /al limite\. Si rinnova: /);
  // Its program was never tried on Windows: there the owner reads that, whether it is on or off.
  await assert.rejects(ask({ on: 'win32' }), /abbonamento Claude non è disponibile su Windows/);
  await assert.rejects(ask({ on: 'win32', models: {}, language: 'en' }), /subscription is not available on Windows/);
  assert.equal(program.starts(), 0);
});

test('an answer tells which route it used and how many words', HERE, async (t) => {
  const { program, claude } = runner(t);
  const on = { subscription: { enabled: true } };
  const seen: { observation: UsageObservation | null } = { observation: null };
  await askSubscription(
    claude,
    {
      ask: WORDS,
      models: on,
      home: program.folder,
      language: 'it',
      timeZone: 'Europe/Rome',
      timeoutMs: 5000,
      peer: false,
      readings: () => [],
    },
    seen,
  );
  assert.equal(seen.observation!.route, 'subscription');
  assert.equal(seen.observation!.outputTokens, 7);
});

test('its calls are kept with their own name and never count as euros', () => {
  const db = new DatabaseSync(':memory:');
  const store = new UsageStore(db);
  const used: UsageObservation = {
    ...{ route: 'subscription', requestedModel: 'claude-opus-5-6', returnedModel: 'claude-opus-5-6' },
    ...{ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, durationMs: 1, outcome: 'success' },
  };
  store.finish(store.begin('misato.step'), used);
  assert.deepEqual(store.cloudSpend('2000-01-01'), {});
  assert.deepEqual(store.unpricedCloudModels('2000-01-01'), []);
  assert.equal(store.page().items[0]!.observation!.route, 'subscription');
  db.close();
});

test('it is off until the owner turns it on, and local stays the default', () => {
  const local = { baseUrl: 'http://127.0.0.1:11434/v1', model: 'invented' };
  assert.deepEqual(plannedOn({ local }), { route: 'local', subscribed: false });
  assert.throws(() => planModels({ local }, parseRoleSet('misato', ['subscription'])), /models subscription on/);
  const on = planModels({ local }, { subscription: { enabled: true } });
  assert.deepEqual(plannedOn(on), { route: 'local', subscribed: false });
  const chosen = planModels(on, parseRoleSet('misato', ['subscription', 'haiku']));
  assert.deepEqual(chosen.roles!.misato, { route: 'subscription', model: 'claude-haiku-5-5' });
  assert.deepEqual(plannedOn(chosen), { route: 'cloud', subscribed: true });
  assert.deepEqual(plannedOn(chosen, { watch: {} }), { route: 'local', subscribed: false });
  assert.deepEqual(plannedOn(chosen, { route: 'claude-api' }), { route: 'cloud', subscribed: false });
  assert.throws(() => planModels(chosen, { subscription: { enabled: false } }), /move Misato/);
  assert.throws(() => parseRoleSet('consultant', ['subscription']), /only for Misato/);
  assert.throws(() => validateModels({ subscription: { enabled: true, key: 'x' } }), /models.subscription/);
});
