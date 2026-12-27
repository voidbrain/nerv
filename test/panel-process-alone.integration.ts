// F-011-T08: the panel link through the real service: closed until config says so, then open beside the other two.
// "-alone": npm run test:headless runs it after the other files, one at a time. Beside them these steps took the native
// listener's test from about 10 s to 25 s, and headless.integration.ts ran out of its 30 s twice (PR #2675).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { request } from 'node:https';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadNativeTLS } from '../src/native-auth.ts';
import { panelAddress } from '../src/panel-server.ts';
test(
  'the panel link opens only when config names it, and leaves the other two on this machine alone',
  { timeout: 90000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-panel-process-'));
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
    let panelPort = 0;
    let panelOpen = false;
    const reaches = (to: number, address = '127.0.0.1') =>
      new Promise<boolean>((done) => {
        const socket = connect(to, address);
        socket.once('connect', () => (socket.destroy(), done(true)));
        socket.once('error', () => done(false));
        socket.setTimeout(2000, () => (socket.destroy(), done(false)));
      });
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
      panelOpen = await reaches(panelPort);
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
      panelPort = await port();
      while (panelPort === webPort || panelPort === nativePort) panelPort = await port();
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({ port: webPort, nativePort, language: 'it', timeZone: 'Europe/Rome' }),
      );
      const first = await launch();
      // F-011-T08: nothing opens on the network until config says so.
      assert.equal(panelOpen, false);
      await stop(first);
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          port: webPort,
          nativePort,
          panel: { port: panelPort },
          language: 'it',
          timeZone: 'Europe/Rome',
        }),
      );
      const tls = loadNativeTLS(home)!;
      const second = await launch();
      assert.equal(panelOpen, true);
      const pair = spawnSync(
        process.execPath,
        ['src/cli.ts', 'pair', '--panel', 'Kitchen', '--read-only', '--host', '192.0.2.2'],
        { env, encoding: 'utf8' },
      );
      assert.equal(pair.status, 0, pair.stderr);
      // A mistyped option never makes a panel that may do more.
      for (const wrong of [
        ['--readonly'],
        ['--readonly', '--host'],
        ['--host', '--read-only'],
        ['--read-only', '--queues'],
        ['--resume', '--read-only'],
      ]) {
        const typo = spawnSync(process.execPath, ['src/cli.ts', 'pair', '--panel', 'Kitchen', ...wrong], {
          env,
          encoding: 'utf8',
        });
        assert.notEqual(typo.status, 0, wrong.join(' '));
        assert.doesNotMatch(typo.stdout, /nerv1:/);
      }
      // F-011-T09: what a panel may do with the queues is asked for by name, never given with the rest.
      const scopes = (options: string[]) => {
        const made = spawnSync(
          process.execPath,
          ['src/cli.ts', 'pair', '--panel', 'Kitchen', ...options, '--host', '192.0.2.2'],
          { env, encoding: 'utf8' },
        );
        assert.equal(made.status, 0, made.stderr);
        const auth = new DatabaseSync(join(home, 'native-auth.sqlite'), { readOnly: true });
        const last = auth.prepare('SELECT scopes FROM panel_tickets ORDER BY expires DESC').get();
        auth.close();
        return (last as { scopes: string }).scopes;
      };
      assert.equal(scopes([]), 'read decide ask');
      assert.equal(scopes(['--queues']), 'read decide ask queues');
      assert.equal(scopes(['--queues', '--resume']), 'read decide ask queues resume');
      // The other two still listen on this machine alone. A VPN's tunnel answers on every port: not an address to ask.
      const free = await port();
      for (const { address } of Object.values(networkInterfaces())
        .flatMap((all) => all ?? [])
        .filter((a) => a.family === 'IPv4' && !a.internal)) {
        if (await reaches(free, address)) continue;
        // It answers on the home network's addresses and hangs up on any other.
        const answered = await new Promise<number | undefined>((done) => {
          const req = request(
            {
              hostname: address,
              port: panelPort,
              path: '/api/panel',
              ca: tls.cert,
              checkServerIdentity: () => undefined,
            },
            (res) => (res.resume(), done(res.statusCode)),
          );
          req.on('error', () => done(undefined));
          req.end();
        });
        assert.equal(answered, panelAddress(address) ? 401 : undefined);
        for (const to of [webPort, nativePort]) assert.equal(await reaches(to, address), false);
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
