import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { connect, createServer } from 'node:net';
import { request } from 'node:https';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNativeTLS, NativeAuth, nativeAdmin, type Invitation } from '../src/native-auth.ts';
import { readToken } from '../src/config.ts';
import { panelAddress } from '../src/panel-server.ts';
test(
  'native TLS listener joins service lifecycle and paired credentials survive restart',
  { timeout: 90000 },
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
      const third = await launch();
      assert.equal(panelOpen, true);
      const pair = spawnSync(
        process.execPath,
        ['src/cli.ts', 'pair', '--panel', 'Kitchen', '--read-only', '--host', '192.168.0.2'],
        { env, encoding: 'utf8' },
      );
      assert.equal(pair.status, 0, pair.stderr);
      // A mistyped option never makes a panel that may do more.
      const typo = spawnSync(process.execPath, ['src/cli.ts', 'pair', '--panel', 'Kitchen', '--readonly'], {
        env,
        encoding: 'utf8',
      });
      assert.notEqual(typo.status, 0);
      assert.doesNotMatch(typo.stdout, /nerv1:/);
      assert.match(
        pair.stdout,
        new RegExp(`^nerv1:192\\.168\\.0\\.2:${panelPort}:${tls.fingerprint}:[a-f0-9]{64}$`, 'm'),
      );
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
      await stop(third);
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
