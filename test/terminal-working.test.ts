// F-174-T51: before an update or a stop ends the terminals, the owner hears in which an agent still works, and nothing
// goes on without his yes. An update nobody can answer, the night's say, leaves that time out and says why. Own data
// folders and invented names; the owner's NERV is never asked.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateAutoUpdate } from '../src/update-policy.ts';
import { executeManualUpdate } from '../src/manual-update.ts';
import { makeServer } from '../src/server.ts';
import { serviceCommand } from '../src/service.ts';
import { Store } from '../src/store.ts';
import { activeDrain, clearDrain, stoppingForUpdate } from '../src/eva-jobs.ts';
import { startHostServer } from '../src/terminal-host-server.ts';
import { hostSecretPath, hostSocketPath } from '../src/terminal-launchd.ts';
import { endOpenTerminal, saveOpenTerminal } from '../src/terminal-layout.ts';
import { terminalsAllow } from '../src/terminal-update.ts';
import { agentsAllow, workingAgents } from '../src/terminal-working.ts';
import { Terminals, type HostEvent, type HostRequest } from '../src/terminals.ts';
import { drainLive } from '../src/update-drain.ts';
import { openStore } from './fixtures/open-terminals.ts';

const TOKEN = 't'.repeat(32);
const REVISION = 'b'.repeat(40);
const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets' : false };

/** A data folder of its own (not the default one, unless `userHome` is given) and a service that answers there. */
async function base(t: TestContext) {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'w')));
  const home = join(userHome, '.nerv');
  mkdirSync(home, { mode: 0o700 });
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  let hear: (e: HostEvent) => void = () => {};
  let now = Date.parse('2026-12-27T10:00:00Z');
  const terminals = new Terminals({
    folders: () => [{ id: 'home', label: '~', path: home }],
    record: { open: async () => 'sortie', close: async (x) => endOpenTerminal(store.db, x.id) },
    open: openStore(store.db),
    guard: (command) => command,
    hasProgram: () => true,
    clock: () => now,
    env: { SHELL: '/bin/sh', HOME: home, PATH: '/usr/bin' },
    startHost: (h) => {
      hear = h;
      return {
        send: (m: HostRequest) => {
          if (m.type === 'open') queueMicrotask(() => hear({ type: 'opened', id: m.id }));
        },
        stop: async () => hear({ type: 'gone' }),
      };
    },
  });
  const server = makeServer(store, TOKEN, { terminals });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  writeFileSync(join(home, 'token'), TOKEN + '\n', { mode: 0o600 });
  writeFileSync(
    join(home, 'config.json'),
    JSON.stringify({
      port,
      language: 'en',
      timeZone: 'UTC',
      base: { id: 'FIXTURE-01', name: 'Fixture' },
      models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'invented' } },
    }),
  );
  let up = true;
  const down = async () => {
    if (!up) return;
    up = false;
    await new Promise<void>((done) => {
      server.close(() => done());
      server.closeAllConnections();
    });
  };
  t.after(async () => {
    await terminals.stop();
    await down();
    store.close();
    rmSync(userHome, { recursive: true, force: true });
  });
  const open = async (agent?: string) =>
    (await terminals.open({ folder: 'home', ...(agent && { agent }) }, 'dashboard')).id;
  const kept = (n: number, label: string) =>
    saveOpenTerminal(store.db, {
      id: `00000000-0000-4000-8000-00000000000${n}`,
      sortieId: 's',
      folder: '/invented',
      device: 'dashboard',
      started: '2026-12-27T10:00:00.000Z',
      mains: {},
      label,
    });
  return {
    home,
    userHome,
    port,
    store,
    terminals,
    open,
    kept,
    down,
    say: (e: HostEvent) => hear(e),
    later: (ms: number) => (now += ms),
  };
}
const update = (b: { home: string }, more: Partial<Parameters<typeof terminalsAllow>[0]> = {}) =>
  terminalsAllow(
    {
      home: b.home,
      source: '/invented',
      git: async () => assert.fail('the host ends anyway: its number does not matter'),
      language: 'en',
      ...more,
    },
    REVISION,
  );

test('an agent that works or may work is named; one that waits or has ended and a plain shell are not', async (t) => {
  const b = await base(t);
  await b.open();
  const [quiet, waits, ended] = [await b.open('claude'), await b.open('qwen'), await b.open('agy')];
  const other = await b.open('opencode');
  b.say({ type: 'front', id: ended, name: 'agy' });
  b.say({ type: 'front', id: ended, name: 'sh' });
  b.say({ type: 'data', id: quiet, data: Buffer.from('reads') });
  b.later(60_000);
  b.say({ type: 'data', id: waits, data: Buffer.from('May I?\x07') });
  assert.deepEqual(
    (await b.terminals.list()).terminals.map((x) => x.says?.state),
    [undefined, 'quiet', 'waiting', 'ended', 'quiet'],
  );
  const working = [
    { id: quiet, name: 'Claude Code · ~' },
    { id: other, name: 'OpenCode · ~' },
  ];
  assert.deepEqual(await b.terminals.working(), working);
  assert.deepEqual(await workingAgents(b.home, 'en'), working, 'as the command asks it');
  const by = (bearer: string) =>
    fetch(`http://127.0.0.1:${b.port}/api/terminals/working`, { headers: { authorization: `Bearer ${bearer}` } });
  assert.equal((await by(TOKEN)).status, 200);
  assert.equal((await by('x'.repeat(32))).status, 401);
});

test(
  'a service that does not answer: its own terminals are gone, those of a host that runs may work',
  posix,
  async (t) => {
    const b = await base(t);
    b.kept(1, 'Claude Code · relay · fix');
    b.kept(2, 'relay · fix');
    await b.down();
    assert.deepEqual(await workingAgents(b.home, 'en'), []);
    const own = { platform: 'darwin' as const, userHome: b.userHome };
    assert.deepEqual(await workingAgents(b.home, 'en', own), [], 'no host either');
    const host = await startHostServer({ socketPath: hostSocketPath(b.home), secretPath: hostSecretPath(b.home) });
    t.after(() => host.close());
    assert.deepEqual(
      await workingAgents(b.home, 'en', own),
      [{ id: '00000000-0000-4000-8000-000000000001', name: 'Claude Code · relay · fix' }],
      'unknown counts as working',
    );
  },
);

test('it asks once for each terminal, takes only a yes, and without an owner to ask it is a no', async () => {
  const asked: string[] = [];
  let names = [{ id: '1', name: 'Claude Code · ~' }];
  const allow = (answer?: string, language: 'en' | 'it' = 'en') =>
    agentsAllow({
      home: '/invented',
      language,
      working: async () => names,
      ...(answer !== undefined && { ask: async (q: string) => (asked.push(q), answer) }),
    });
  const [why, next] = await allow()();
  assert.equal(why, 'An agent still works in these terminals, and stopping NERV ends them: Claude Code · ~.');
  assert.equal(next, 'Let it finish or close them, or run this in a terminal and answer yes.');
  assert.match((await allow(undefined, 'it')())[0]!, /^In questi terminali un agente lavora ancora/);
  for (const no of ['', 'n', 'maybe']) assert.equal((await allow(no)()).length, 2, no);
  asked.length = 0;
  const yes = allow('y');
  assert.deepEqual(await yes(), []);
  assert.deepEqual(await yes(), []);
  assert.equal(asked.length, 1, 'the same terminal is not asked about twice');
  assert.match(asked[0]!, /Claude Code · ~\.\nStop anyway\? \[y\/N\] $/);
  names = [...names, { id: '2', name: 'Claude Code · ~' }];
  assert.deepEqual(await yes(), []);
  assert.match(asked[1]!, /ends them: Claude Code · ~\./, 'a second one in the same folder began meanwhile');
  assert.equal(asked.length, 2);
  names = [{ id: '3', name: 'Codex · \x1b[2J\x9brelay\r\u202e\u2028x' }];
  assert.match((await allow()())[0]!, /ends them: Codex · \[2Jrelayx\.$/, 'nothing in a name steers the terminal');
});

test('nerv service stop and uninstall stop nothing without a yes; a restart asks only where it ends them', async (t) => {
  const b = await base(t);
  const by = async (action: string, answer: string[]) => {
    const order: string[] = [];
    const ends = { before: async () => void order.push('ends'), after: async () => {} };
    const failed = await serviceCommand(
      action,
      b.home,
      (a) => void order.push(a),
      { agents: async () => answer },
      ends,
      { timeoutMs: 0, say: () => {} },
    ).then(
      () => '',
      (e: Error) => e.message,
    );
    return { order, failed };
  };
  const held = ['Named.', 'Close them.'];
  for (const action of ['stop', 'uninstall', 'restart'])
    assert.deepEqual(await by(action, held), { order: [], failed: 'Named. Close them. Nothing was stopped.' });
  assert.equal(activeDrain(b.store.db), undefined, 'jobs may start again');
  assert.deepEqual((await by('start', held)).order, ['start'], 'a start ends nothing');
  assert.ok((await by('uninstall', [])).order.includes('uninstall'));
});

test('a terminal only the service knows of is named, also when the database has none open', async (t) => {
  const b = await base(t);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ working: [{ id: 'x', name: '' }] }));
  assert.deepEqual(await workingAgents(b.home, 'en'), [{ id: 'x', name: 'a terminal NERV did not open' }]);
});

test('the question asked while no coding job may start can be cancelled, and unanswered it is a no', async (t) => {
  const b = await base(t);
  /** Nobody works at first; then the question stands until `signal` takes it away. */
  const unanswered = () => {
    const seen = { asked: 0, ended: false };
    const agents = (signal?: AbortSignal) =>
      seen.asked++
        ? new Promise<string[]>((done) =>
            signal?.addEventListener('abort', () => {
              seen.ended = true;
              done(['No answer.']);
            }),
          )
        : Promise.resolve([]);
    return { seen, agents };
  };
  const until = async (ok: () => boolean) => {
    for (const end = Date.now() + 10_000; !ok(); await new Promise((d) => setTimeout(d, 5)))
      if (Date.now() > end) throw new Error('Timed out.');
  };
  const one = unanswered();
  const first = drainLive(b.home, 'stop', { agents: one.agents });
  await until(() => one.seen.asked === 2);
  assert.ok(activeDrain(b.store.db), 'no job starts meanwhile');
  assert.equal(stoppingForUpdate(b.store.db), false, 'actions still may');
  assert.equal(clearDrain(b.store.db), true, 'nerv update --cancel-drain');
  const cancelled = await first;
  assert.ok(!cancelled.ok);
  assert.match(cancelled.reasons[0]!, /^The drain was cancelled/);
  assert.ok(one.seen.ended, 'the question goes away');

  const two = unanswered();
  const late = await drainLive(b.home, 'stop', { agents: two.agents, answerMs: 50 });
  assert.ok(!late.ok);
  assert.match(late.reasons[0]!, /Nobody answered/);
  assert.ok(two.seen.ended);
  assert.equal(activeDrain(b.store.db), undefined, 'jobs may start again');
});

test('an agent that begins while the coding jobs are waited for is asked about too', async (t) => {
  const b = await base(t);
  const answers = [[], ['Named.', 'Close them.']];
  const drain = await drainLive(b.home, 'stop', { agents: async () => answers.shift() ?? [] });
  assert.deepEqual(drain, { ok: false, reasons: ['Named.'], recovery: ['Close them.'] });
  assert.equal(activeDrain(b.store.db), undefined, 'the drain is let go');
});

test('an update that ends the terminals asks first; one that leaves them does not', posix, async (t) => {
  const b = await base(t);
  assert.deepEqual(await update(b), [], 'no agent works');
  await b.open('claude');
  const [why, next] = await update(b);
  assert.equal(why, 'An agent still works in these terminals, and the update ends them: Claude Code · ~.');
  assert.equal(next, 'Let it finish or close them, or run nerv update in a terminal and answer yes.');
  assert.match((await update(b, { language: 'it' }))[0]!, /l’aggiornamento li chiude: Claude Code · ~\.$/);
  const asked: string[] = [];
  assert.deepEqual(await update(b, { ask: async (q) => (asked.push(q), 'y') }), []);
  assert.match(asked[0]!, /Update anyway\? \[y\/N\] $/);
  // The default data folder has a host of its own: the terminals go on through the update, so nothing is asked.
  assert.deepEqual(await update(b, { platform: 'darwin', userHome: b.userHome }), []);
});

test('the update of the night leaves that night out and says which agent works', async (t) => {
  const b = await base(t);
  await b.open('claude');
  const available = async () => ({ status: 'update-available', availableRevision: REVISION }) as never;
  let handed: string | undefined;
  const night = await evaluateAutoUpdate(
    { resolveUpdate: available, inService: true, startUpdater: async (x) => void (handed = x.revision) },
    { policy: { enabled: true, channels: ['main'], targets: ['local'] } as never, target: 'local' },
  );
  assert.equal(night.outcome, 'started');
  // The updater it starts is outside the service and has no terminal to ask in.
  const result = await executeManualUpdate(
    {
      resolveUpdate: available,
      lifecycleHost: () => ({ inspect: async () => ({ registration: 'owned', runtime: 'owned', pids: [1] }) }) as never,
      stopFirst: true,
      terminals: () => update(b),
      drain: async () => assert.fail('no drain') as never,
      plan: async () => assert.fail('no plan') as never,
    },
    { revision: handed! },
  );
  assert.equal(result.outcome, 'refused');
  assert.match(result.reasons.join(' '), /the update ends them: Claude Code · ~\./);
  assert.ok(result.recovery.includes('Nothing was stopped; NERV keeps running the current revision.'));
});

test('an update looks again after it waited for the coding jobs, before it stops anything', async (t) => {
  const b = await base(t);
  const running = 'Stop the selected service and descendants first.';
  const answers = [[], ['Named.', 'Close them.']];
  const result = await executeManualUpdate(
    {
      resolveUpdate: async () => ({ status: 'update-available', availableRevision: REVISION }) as never,
      lifecycleHost: () => ({ inspect: async () => ({ registration: 'owned', runtime: 'owned', pids: [1] }) }) as never,
      stopFirst: true,
      terminals: async () => answers.shift() ?? [],
      drain: async (_stopped, agents) => drainLive(b.home, 'update', { agents }),
      plan: async () => ({ digest: 'd', blockers: [running] }) as never,
      applyPlan: async () => assert.fail('nothing is stopped') as never,
    },
    { revision: REVISION },
  );
  assert.equal(result.outcome, 'refused');
  assert.deepEqual(result.reasons, ['Named.']);
  assert.equal(activeDrain(b.store.db), undefined, 'the drain is let go');
});
