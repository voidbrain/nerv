// F-174-T72: an update to another terminal protocol names the open terminals and asks; one nobody can answer waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeManualUpdate } from '../src/manual-update.ts';
import { Store } from '../src/store.ts';
import { startHostServer } from '../src/terminal-host-server.ts';
import { hostSecretPath, hostSocketPath } from '../src/terminal-launchd.ts';
import { endOpenTerminal, saveOpenTerminal } from '../src/terminal-layout.ts';
import { runningHostProtocol, terminalsAllow } from '../src/terminal-update.ts';

const posix = { skip: process.platform === 'win32' ? 'Unix domain sockets' : false };
const REVISION = 'b'.repeat(40);

test('the open terminals are named before an update that cannot show them any more', posix, async (t) => {
  const userHome = realpathSync(mkdtempSync(join(tmpdir(), 'u')));
  const home = join(userHome, '.nerv');
  mkdirSync(home, { mode: 0o700 });
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  const place = { socketPath: hostSocketPath(home), secretPath: hostSecretPath(home) };
  t.after(() => {
    store.close();
    rmSync(userHome, { recursive: true, force: true });
  });
  let next = 'export const TERMINAL_PROTOCOL = 7;\n';
  const asked: string[] = [];
  const allow = (answer?: string, language: 'en' | 'it' = 'en') =>
    terminalsAllow(
      {
        home,
        source: '/invented',
        git: async (args) => {
          assert.deepEqual(args, ['show', `${REVISION}:src/terminal-channel.ts`]);
          return next ? { status: 0, out: next, err: '' } : { status: 128, out: '', err: 'no such path' };
        },
        language,
        platform: 'darwin',
        userHome,
        ...(answer !== undefined && {
          ask: async (question: string) => {
            asked.push(question);
            return answer;
          },
        }),
      },
      REVISION,
    );

  assert.equal(await runningHostProtocol(place.socketPath), undefined, 'no host');
  assert.deepEqual(await allow(), []);
  const host = await startHostServer({ ...place, protocol: 6 });
  t.after(() => host.close());
  assert.equal(await runningHostProtocol(place.socketPath), 6);
  assert.deepEqual(await allow(), [], 'a host without a terminal is replaced');

  const save = (n: number, label: string) => {
    const id = `00000000-0000-4000-8000-00000000000${n}`;
    const started = '2026-12-25T10:00:00.000Z';
    saveOpenTerminal(store.db, {
      id,
      sortieId: 's',
      folder: '/invented',
      device: 'dashboard',
      started,
      mains: {},
      label,
    });
    return id;
  };
  save(1, 'Claude Code · relay · fix-1');
  save(2, 'Home');
  endOpenTerminal(store.db, save(3, 'Ended'));

  const refused = await allow();
  assert.match(refused[0]!, /only close them: Claude Code · relay · fix-1, Home\.$/);
  assert.equal(refused.length, 2);
  assert.match((await allow(undefined, 'it'))[0]!, /solo chiuderli: Claude Code/);
  assert.equal((await allow('')).length, 2, 'no answer is a no');
  assert.deepEqual(await allow('y'), []);
  assert.deepEqual(await allow('sì', 'it'), []);
  assert.match(asked[0]!, /Update now\? \[y\/N\] $/);
  next = '';
  assert.equal((await allow()).length, 2, 'a version from before has no such host at all');
  next = 'export const TERMINAL_PROTOCOL = 6;\n';
  assert.deepEqual(await allow(), [], 'the same number');
});

test('a refusal comes after the fetch and before anything is drained or stopped', async () => {
  const order: string[] = [];
  const result = await executeManualUpdate(
    {
      resolveUpdate: async () => ({ status: 'update-available', availableRevision: REVISION }) as never,
      lifecycleHost: () => ({ inspect: async () => ({ registration: 'owned', runtime: 'owned', pids: [1] }) }) as never,
      stopFirst: true,
      fetchRevision: async () => void order.push('fetch'),
      terminals: async () => {
        order.push('terminals');
        return ['Named.', 'Close them first.'];
      },
      drain: async () => assert.fail('no drain') as never,
      plan: async () => assert.fail('no plan') as never,
    },
    { revision: REVISION },
  );
  assert.deepEqual(order, ['fetch', 'terminals']);
  assert.equal(result.outcome, 'refused');
  assert.deepEqual(result.reasons, ['Named.']);
  assert.deepEqual(result.recovery, [
    'Close them first.',
    'Nothing was stopped; NERV keeps running the current revision.',
  ]);
});
