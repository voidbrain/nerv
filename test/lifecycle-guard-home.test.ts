import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { serviceFixture } from './mac-service-fixture.ts';
import { planService, applyService, assertServiceStartup } from '../src/node-lifecycle-execution.ts';

const supported = { skip: process.platform === 'win32' || process.getuid?.() === 0 };

// B-365 (and B-273): the CLI read the lifecycle journal under the user's home for every data folder, so a test run on
// the owner's Mac failed whenever the live service held an unresolved operation. The fixture's user home stands in for
// the real one (the child CLI gets it as HOME); the real home's journal is never read or written.
test(
  "B-365: a CLI command on another data folder runs while the service journal holds an unresolved operation; the service's own home stays guarded",
  supported,
  async () => {
    const f = serviceFixture();
    const other = realpathSync(mkdtempSync(join(tmpdir(), 'nerv-b365-')));
    // The child gets no NERV_* setting of the developer's shell, only the fixture home and the data folder.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NERV_')));
    const cli = (home: string, ...args: string[]) =>
      spawnSync(process.execPath, ['src/cli.ts', ...args], {
        env: { ...env, HOME: f.directory, NERV_HOME: home },
        encoding: 'utf8',
        timeout: 30000,
      });
    const init = (home: string) => cli(home, 'init', '--no-model-setup');
    let checked = false;
    try {
      const p = await planService(f.host, 'install');
      f.setBeforeCommand(async (step) => {
        if (step !== 'register') return;
        await assert.rejects(assertServiceStartup(f.host), /unresolved/);
        const profile = join(other, 'profile');
        const elsewhere = init(profile);
        assert.equal(elsewhere.status, 0, elsewhere.stderr);
        assert.equal(existsSync(join(profile, 'config.json')), true);
        // The service's folder stays fenced under its own path and under a symlink to it (design review, #1603).
        const alias = join(other, 'alias');
        symlinkSync(f.host.context.home, alias);
        for (const home of [f.host.context.home, alias]) {
          const refused = init(home);
          assert.notEqual(refused.status, 0, home + ' must stay fenced');
          assert.match(refused.stderr, /Lifecycle operation is unresolved/);
        }
        // `nerv service` drives the one OS service whatever folder it is given, so it stays fenced too. An unknown
        // action is harmless if the fence were missing: it ends in the usage error instead of the refusal.
        const service = cli(profile, 'service', 'neutral-unknown-action');
        assert.notEqual(service.status, 0);
        assert.match(service.stderr, /Lifecycle operation is unresolved/);
        checked = true;
      });
      await applyService(f.host, p, p.digest);
      assert.equal(checked, true);
    } finally {
      f.close();
      rmSync(other, { recursive: true, force: true });
    }
  },
);
