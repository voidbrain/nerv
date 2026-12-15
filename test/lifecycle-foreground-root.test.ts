// B-289-T01: a NERV server run in the foreground outside the service manager's tree (a test `node src/cli.ts serve` in
// another worktree) is not the service's: the stop never waits for it. A stop, update or uninstall plan refuses at plan
// time while it runs, naming its pid and folder; nothing is stopped. Fake ps and lsof; neutral invented paths.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { blockers, serviceProcesses, type ServiceObservation, type command } from '../src/node-lifecycle-execution.ts';

const PS = [
  '  500     1 /opt/node/bin/node /opt/node/bin/node --use-system-ca /home/ada/.nerv-app/src/cli.ts serve',
  '  501   500 /opt/node/bin/node /opt/node/bin/node /home/ada/.nerv-app/src/nervous-process.ts',
  '  900   700 node node src/cli.ts serve',
  '  901   900 node node src/nervous-process.ts',
  '  950     1 /bin/zsh -zsh',
].join('\n');
const run = (async (
  program: string,
  args: string[],
  _cwd?: string,
  _t?: number,
  _e?: unknown,
  filter?: (l: string) => string,
) => {
  if (program === 'ps')
    return {
      status: 0,
      out: PS.split('\n')
        .map((l) => (filter ? filter(l) : l))
        .join('\n'),
      err: '',
    };
  if (program === 'lsof' && args.includes('900'))
    return { status: 0, out: 'p900\nfcwd\nn/home/ada/worktrees/neutral\n', err: '' };
  throw Error('unexpected ' + program + ' ' + args.join(' '));
}) as unknown as typeof command;

const observed = (extra: Partial<ServiceObservation>): ServiceObservation => ({
  revision: 'a'.repeat(40),
  schema: 0,
  profile: 'p',
  definition: 'owned',
  registration: 'owned',
  runtime: 'owned',
  pids: [500, 501],
  servicePid: 500,
  session: true,
  clean: true,
  legacy: false,
  pending: false,
  built: true,
  ...extra,
});

describe('B-289-T01 a foreground NERV server outside the service', () => {
  it("is left out of the service's processes and named with its folder", async () => {
    const found = await serviceProcesses(run, 500);
    assert.deepEqual(found, { pids: [500, 501], foreground: [{ pid: 900, folder: '/home/ada/worktrees/neutral' }] });
  });

  it('refuses a stop, update or uninstall plan, naming its pid and folder; a start is not refused for it', () => {
    const o = observed({ foreground: [{ pid: 900, folder: '/home/ada/worktrees/neutral' }] });
    for (const action of ['stop', 'update', 'uninstall'] as const) {
      const line = blockers(action, o, 'b'.repeat(40)).find((b) => b.includes('900')) ?? '';
      assert.match(line, /pid 900/);
      assert.match(line, /\/home\/ada\/worktrees\/neutral/);
      assert.match(line, /stop it first/i);
    }
    assert.ok(!blockers('start', o).some((b) => b.includes('pid 900')));
  });
});
