// B-589-T03, B-555-T05: what the owner hears when NERV started although an update was held, and that it is said once.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { serviceFixture } from './mac-service-fixture.ts';
import { holdUncertainUpdate } from './uncertain-update.ts';
import { applyService, planService, serviceReceipt, type ServiceReceipt } from '../src/node-lifecycle-execution.ts';
import { DatabaseSync } from 'node:sqlite';
import { guardService, type HeldStart } from '../src/service-startup.ts';
import { tellStartedAgain } from '../src/updater-killed.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

/** A running NERV whose update passed its check and was left `running` by this updater. */
async function checked(
  pid: number | undefined,
  check: (f: ReturnType<typeof serviceFixture>, r: ServiceReceipt) => Promise<void>,
) {
  const f = serviceFixture();
  try {
    const install = await planService(f.host, 'install');
    await applyService(f.host, install, install.digest);
    f.host.authorizedStart = async () => true;
    const receipt = await holdUncertainUpdate(f.host, { state: 'running', ...(pid ? { pid } : {}) });
    const db = new DatabaseSync(join(f.directory, '.nerv-lifecycle/journal.sqlite'));
    db.prepare("UPDATE operations SET receipt=json_set(receipt,'$.health',json(?)) WHERE digest=?").run(
      JSON.stringify({ ok: true, commit: 'a'.repeat(40) }),
      receipt.digest,
    );
    db.close();
    await check(f, receipt);
  } finally {
    f.close();
  }
}
const quiet = { refused: async () => {}, started: () => {} };

for (const language of ['en', 'it'])
  test(
    `NERV says once that it started again on the checked version, and how to close the update (${language})`,
    supported,
    () =>
      checked(undefined, async (f, receipt) => {
        const { home } = f.host.context;
        const config = join(home, 'config.json');
        writeFileSync(config, JSON.stringify({ ...(JSON.parse(readFileSync(config, 'utf8')) as object), language }));
        let start: HeldStart | undefined;
        await guardService(f.host, true, { ...quiet, started: (_host, s) => void (start = s) });
        assert.equal(start?.version, 'checked');
        const now = serviceReceipt(f.host, receipt.digest) as ServiceReceipt;
        assert.equal(now.state, 'uncertain', 'nerv update --confirm-running can close it');
        assert.match(now.recovery![0]!, new RegExp(`--confirm-running ${receipt.fence}`));
        const texts: string[] = [];
        const from = { host: f.host, start: start!, home };
        await tellStartedAgain(async () => Promise.reject(Error('no inbox yet')), from);
        for (let i = 0; i < 2; i++) await tellStartedAgain(async (text) => void texts.push(text), from);
        assert.equal(texts.length, 1);
        assert.match(texts[0]!, new RegExp(`--confirm-running ${receipt.fence}`));
      }),
  );

test('an updater that still runs closes its update itself: nothing is changed or said', supported, () =>
  checked(process.pid, async (f, receipt) => {
    f.host.identity = async () => receipt.identity;
    await guardService(f.host, true, { ...quiet, started: () => assert.fail('said') });
    assert.equal((serviceReceipt(f.host, receipt.digest) as ServiceReceipt).state, 'running');
  }),
);

test('a report that fails does not keep an allowed NERV from starting', supported, () =>
  checked(undefined, async (f) => {
    await guardService(f.host, true, {
      ...quiet,
      started: () => {
        throw Error('disk full');
      },
    });
  }),
);
