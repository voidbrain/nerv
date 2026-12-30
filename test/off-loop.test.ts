import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { offLoop } from '../src/off-loop.ts';
import { proposeFromOrigin } from '../src/solution-order-job.ts';
import { makeFakeCoordinator, ORDER_TEXT } from './fixtures/solution-order.ts';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const shQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;
const orderBase = createHash('sha256').update(ORDER_TEXT).digest('hex');

/** Stand-in upload-pack on origin that waits `seconds` before serving the bare remote. */
function waitingRemote(fake: { root: string; checkout: string }, seconds: number, logFile?: string) {
  const script = join(fake.root, `upload-pack-${seconds}.sh`);
  const lines = ['#!/bin/sh'];
  if (logFile) lines.push(`printf 'start\\n' >> ${shQuote(logFile)}`);
  lines.push(`sleep ${seconds}`);
  if (logFile) lines.push(`printf 'end\\n' >> ${shQuote(logFile)}`);
  lines.push('exec git upload-pack "$@"');
  writeFileSync(script, `${lines.join('\n')}\n`);
  chmodSync(script, 0o755);
  const args = ['-C', fake.checkout, 'config', 'remote.origin.uploadpack', shQuote(script)];
  execFileSync('git', args, { stdio: 'pipe' });
}

describe('offLoop origin-fetch worker queue', () => {
  it(
    'keeps a timer ticking while a stand-in remote waits 2 s',
    { skip: process.platform === 'win32', timeout: 60_000 },
    async () => {
      const fake = makeFakeCoordinator();
      dirs.push(fake.root);
      waitingRemote(fake, 2);

      let ticks = 0;
      const started = Date.now();
      const timer = setInterval(() => {
        ticks++;
      }, 50);
      try {
        const view = await offLoop('showPositionsFromOrigin', { checkout: fake.checkout });
        assert.ok(view.state === 'ready');
        assert.deepEqual(view.areaOrder, ['alpha:core', 'beta:core', 'alpha:docs']);
      } finally {
        clearInterval(timer);
      }
      const elapsed = Date.now() - started;
      assert.ok(elapsed >= 1_800, `expected the 2 s remote to wait (${elapsed} ms)`);
      assert.ok(ticks >= 10, `expected timer ticks while fetching off-loop (got ${ticks})`);
    },
  );

  it(
    'runs two concurrent calls one after another and both answer',
    { skip: process.platform === 'win32', timeout: 60_000 },
    async () => {
      const fake = makeFakeCoordinator();
      dirs.push(fake.root);
      const logFile = join(fake.root, 'calls.log');
      waitingRemote(fake, 1, logFile);

      const [positions, proposal] = await Promise.all([
        offLoop('showPositionsFromOrigin', { checkout: fake.checkout }),
        offLoop('proposeFromOrigin', {
          checkout: fake.checkout,
          refs: ['beta:F-002', 'alpha:F-001', 'alpha:F-003'],
          deps: {},
          base: orderBase,
        }),
      ]);
      assert.ok(positions.state === 'ready');
      assert.deepEqual(positions.areaOrder, ['alpha:core', 'beta:core', 'alpha:docs']);
      assert.ok(proposal.ok);
      assert.equal(proposal.moves.length, 2);
      assert.deepEqual(readFileSync(logFile, 'utf8').trim().split('\n'), ['start', 'end', 'start', 'end']);
    },
  );

  it('rejects with the same error message and still answers the next call', { timeout: 60_000 }, async () => {
    const fake = makeFakeCoordinator();
    dirs.push(fake.root);
    const bad = {
      checkout: fake.checkout,
      refs: ['alpha:F-001', 'beta:F-002', 'alpha:F-003'],
      deps: {},
      base: orderBase,
      baseBranch: 'no-such-branch',
    };
    let directMessage = '';
    try {
      proposeFromOrigin(bad);
      assert.fail('expected proposeFromOrigin to throw');
    } catch (e) {
      directMessage = e instanceof Error ? e.message : String(e);
    }
    await assert.rejects(
      () => offLoop('proposeFromOrigin', bad),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, directMessage);
        return true;
      },
    );
    const [positions, proposal] = await Promise.all([
      offLoop('showPositionsFromOrigin', { checkout: fake.checkout }),
      offLoop('proposeFromOrigin', {
        checkout: fake.checkout,
        refs: ['beta:F-002', 'alpha:F-001', 'alpha:F-003'],
        deps: {},
        base: orderBase,
      }),
    ]);
    assert.ok(positions.state === 'ready');
    assert.ok(proposal.ok);
  });
});
