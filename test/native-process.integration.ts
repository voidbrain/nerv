import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { request } from 'node:https';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNativeTLS, NativeAuth, nativeAdmin, type Invitation } from '../src/native-auth.ts';
import { readToken } from '../src/config.ts';
test(
  'native TLS listener joins service lifecycle and paired credentials survive restart',
  { timeout: 60000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-native-process-'));
    let child: ChildProcess | undefined;
    const env: NodeJS.ProcessEnv = { ...process.env, NERV_HOME: home };
    for (const k of ['NERV_TOKEN', 'NERV_PORT', 'NODO_HOME', 'NODO_TOKEN', 'NODO_PORT']) delete env[k];
    const port = async () => {
      const server = createServer();
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const a = server.address();
      assert.ok(a && typeof a === 'object');
      await new Promise<void>((done) => server.close(() => done()));
      return a.port;
    };
    const launch = async () => {
      const value = spawn(process.execPath, ['src/cli.ts', 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
      child = value;
      // B-242: until serve prints its ready line (the native listener is up before it), or exits; a fixed 5 s start
      // failed on a loaded runner. The test's own timeout bounds it.
      await new Promise<void>((done, reject) => {
        let out = '';
        value.once('exit', (code) => reject(new Error('Startup exited ' + code)));
        value.stdout!.on('data', (chunk) => {
          out += chunk;
          if (out.includes('NERV Agency ')) done();
        });
      });
      return value;
    };
    const stop = async (c: ChildProcess) => {
      const exit = once(c, 'exit');
      c.kill('SIGTERM');
      assert.equal((await exit)[0], 0);
      child = undefined;
    };
    try {
      const setup = spawnSync(process.execPath, ['src/cli.ts', 'native-init'], { env, encoding: 'utf8' });
      assert.equal(setup.status, 0, setup.stderr);
      const webPort = await port();
      let nativePort = await port();
      while (nativePort === webPort) nativePort = await port();
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ port: webPort, nativePort, language: 'it', timeZone: 'Europe/Rome' }),
      );
      const first = await launch();
      const invitation = (await nativeAdmin(home, nativePort, readToken(home), '/api/pairing/tickets', 'POST', {
        label: 'Process test',
      })) as Invitation;
      const tls = loadNativeTLS(home)!;
      const claim = await new Promise<{ token: string; runtimeId: string }>((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port: nativePort,
            path: '/api/pairing/claim',
            method: 'POST',
            ca: tls.cert,
            headers: { 'Content-Type': 'application/json' },
          },
          (res) => {
            let data = '';
            res.on('data', (v) => (data += v));
            res.on('end', () => resolve(JSON.parse(data)));
          },
        );
        req.on('error', reject);
        req.end(JSON.stringify({ ticket: invitation.ticket }));
      });
      assert.equal(claim.runtimeId, invitation.runtimeId);
      await stop(first);
      const second = await launch();
      const auth = new NativeAuth(home);
      try {
        assert.equal(auth.authenticate(claim.token), true);
        assert.equal(auth.runtimeId, claim.runtimeId);
      } finally {
        auth.close();
      }
      await stop(second);
    } finally {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit');
        child.kill('SIGKILL');
        await exit;
      }
      rmSync(home, { recursive: true, force: true });
    }
  },
);
