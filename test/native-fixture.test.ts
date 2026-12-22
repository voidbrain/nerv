/** B-554: the fixture of the Swift pairing test starts under NERV's present rules, and native.yml stops when it does not. */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('B-554: the native pairing fixture', () => {
  it('starts, proposes its card and writes both invitations of a listening port', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-native-fixture-'));
    const file = join(dir, 'invitation');
    const child = spawn(process.execPath, ['test/native-fixture.ts'], {
      env: { ...process.env, NERV_NATIVE_FIXTURE: file, TMPDIR: dir, TEMP: dir, TMP: dir },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const exit = once(child, 'exit');
    let errors = '';
    child.stderr.on('data', (d: Buffer) => (errors += d.toString()));
    try {
      const end = Date.now() + 30_000;
      while (!existsSync(file) || !readFileSync(file, 'utf8')) {
        assert.equal(child.exitCode, null, `the fixture stopped: ${errors}`);
        assert.ok(Date.now() < end, 'no invitation in 30 s');
        await new Promise((r) => setTimeout(r, 50));
      }
      const read = (path: string) =>
        JSON.parse(Buffer.from(readFileSync(path, 'utf8'), 'base64url').toString()) as { port: number; ticket: string };
      const invitation = read(file);
      assert.notEqual(read(file + '.renew').ticket, invitation.ticket);
      const socket = connect(invitation.port, '127.0.0.1');
      await once(socket, 'connect');
      socket.destroy();
    } finally {
      if (child.exitCode === null) child.kill('SIGTERM');
      await exit;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it("native.yml's step fails by itself, before any Swift test, when the fixture stops", (t) => {
    if (process.platform === 'win32') return t.skip('the step is a bash script for macOS');
    const step = readFileSync('.github/workflows/native.yml', 'utf8').split(
      '- name: Native pairing and pinned TLS tests',
    )[1]!;
    const script = step
      .split('run: |\n')[1]!
      .split(/\n {6}- /)[0]!
      .replace(/^ {10}/gm, '');
    assert.match(script, /native-fixture\.ts/);
    const dir = mkdtempSync(join(tmpdir(), 'nerv-native-step-'));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const program = (name: string, body: string) => {
        writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
        chmodSync(join(bin, name), 0o755);
      };
      program('node', 'exit 1');
      program('swift', `touch "${join(dir, 'swift-ran')}"`);
      const run = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir },
        encoding: 'utf8',
        timeout: 45_000,
      });
      assert.equal(run.status, 1);
      assert.match(run.stdout, /::error::The pairing fixture/);
      assert.equal(existsSync(join(dir, 'swift-ran')), false, 'no Swift test ran');
      // With the fixture up, the Swift tests run.
      program('node', 'echo invitation > "$NERV_NATIVE_FIXTURE"; sleep 1');
      const good = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', script], {
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: dir },
        encoding: 'utf8',
        timeout: 45_000,
      });
      assert.equal(good.status, 0, good.stderr);
      assert.ok(existsSync(join(dir, 'swift-ran')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
