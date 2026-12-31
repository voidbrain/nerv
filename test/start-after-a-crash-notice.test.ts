// B-589-T03, B-555-T05: what the owner hears when NERV started although an update was held, and that it is said once.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serviceFixture } from './mac-service-fixture.ts';
import { holdUncertainUpdate } from './uncertain-update.ts';
import { leaveUncertain } from '../src/node-lifecycle-apply.ts';
import { serviceReceipt, type ServiceReceipt } from '../src/node-lifecycle-execution.ts';
import { startedAgain } from '../src/updater-killed.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

for (const language of ['en', 'it'] as const)
  test(
    `NERV says once that it started again on the checked version, and how to close the update (${language})`,
    supported,
    async () => {
      const f = serviceFixture();
      try {
        const receipt = await holdUncertainUpdate(f.host, { state: 'running' });
        leaveUncertain(f.host, receipt.fence);
        const now = serviceReceipt(f.host, receipt.digest) as ServiceReceipt;
        assert.equal(now.state, 'uncertain', 'nerv update --confirm-running can close it');
        assert.match(now.recovery![0]!, new RegExp(`--confirm-running ${receipt.fence}`));
        const start = { version: 'checked', fence: receipt.fence } as const;
        assert.match(startedAgain(f.host, start, language)!, new RegExp(`--confirm-running ${receipt.fence}`));
        assert.equal(startedAgain(f.host, start, language), undefined);
      } finally {
        f.close();
      }
    },
  );

test('an update whose updater still runs is left as it is', supported, async () => {
  const f = serviceFixture();
  try {
    const receipt = await holdUncertainUpdate(f.host, { state: 'running', pid: process.pid });
    leaveUncertain(f.host, receipt.fence);
    assert.equal((serviceReceipt(f.host, receipt.digest) as ServiceReceipt).state, 'running');
  } finally {
    f.close();
  }
});
