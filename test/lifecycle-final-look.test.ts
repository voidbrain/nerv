import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceFixture } from './mac-service-fixture.ts';
import { applyService, doctorIdentity, planService, type ServiceObservation } from '../src/node-lifecycle-execution.ts';

// B-589: states the platform adapters' own tests (upgrade-health, linux- and windows-service-lifecycle) do not make.
const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };
const unanswered: Partial<ServiceObservation> = {
  runtime: 'unknown',
  pids: [4343],
  doctor: { outcome: 'timeout', ms: 100, attempts: 1, timeoutMs: 100 },
};

for (const [what, look, says] of [
  ['a foreign registration', { ...unanswered, registration: 'foreign' }, /registration is foreign, expected owned/],
  ['a foreign definition', { ...unanswered, definition: 'foreign' }, /definition is foreign, expected owned/],
  ['another commit in the folder', { ...unanswered, revision: 'd'.repeat(40) }, /installed commit is d{40}/],
  ['a stopped service', { runtime: 'stopped' }, /runtime is stopped, expected owned/],
  ['no process id in the health check', unanswered, /runtime is unknown, expected owned/],
] as [string, Partial<ServiceObservation>, RegExp][])
  test(`B-589: ${what} is not waited for, even when only the next look is right`, supported, async () => {
    const f = serviceFixture();
    try {
      const inspect = f.host.inspect.bind(f.host),
        health = f.host.health!.bind(f.host);
      let looks: number | undefined;
      f.host.finalCheck = { deadlineMs: 500, intervalMs: 5 };
      f.host.inspect = async () => {
        const o = await inspect();
        return looks !== undefined && ++looks === 1 ? { ...o, ...look } : o;
      };
      f.host.health = async (p) => {
        const h = await health(p);
        looks = 0;
        return what.startsWith('no process id') ? h : { ...h, nervousPid: 4343 };
      };
      const plan = await planService(f.host, 'install');
      await assert.rejects(applyService(f.host, plan, plan.digest), says);
      assert.equal(looks, 1);
    } finally {
      f.close();
    }
  });

test('B-589: only a well-formed answer of the doctor can reach a message', () => {
  const pid = '1' as unknown as number;
  assert.deepEqual(
    doctorIdentity({
      base: { id: '\u001b[2Jx' },
      build: { commit: 'a'.repeat(40) + '\n' },
      processes: { nervous: pid },
    }),
    { base: null, commit: null },
  );
  assert.deepEqual(
    doctorIdentity({ base: { id: 'NERV-01' }, build: { commit: 'a'.repeat(40) }, processes: { nervous: 7 } }),
    { base: 'NERV-01', commit: 'a'.repeat(40), nervousPid: 7 },
  );
});
