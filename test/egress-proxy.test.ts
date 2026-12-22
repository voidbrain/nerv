import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer, connect as netConnect, type Server as NetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readScrolls } from '../src/config.ts';
import {
  isBlockedEgressIp,
  resolveAndValidateEgressTarget,
  startEgressProxy,
  type EgressDecision,
} from '../src/egress-proxy.ts';
import { EvaSandboxUnavailableError, runEvaJob } from '../src/eva-runner.ts';
import { parseEgressDestination, validatePolicy } from '../src/policy.ts';

const isDarwinWithSandbox = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const UNCONFINED = join(import.meta.dirname, 'fixtures', 'eva', 'unconfined-sandbox-exec');

async function startNeutralHttpServer(
  handler: (url: string, res: import('node:http').ServerResponse) => void,
): Promise<{ server: HttpServer; port: number; hits: () => number; close: () => Promise<void> }> {
  let count = 0;
  const server = createHttpServer((req, res) => {
    count += 1;
    handler(req.url ?? '/', res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    server,
    port,
    hits: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startNeutralTcpServer(): Promise<{
  server: NetServer;
  port: number;
  hits: () => number;
  close: () => Promise<void>;
}> {
  let count = 0;
  const server = createNetServer((socket) => {
    count += 1;
    socket.end('OK');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    server,
    port,
    hits: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function viaHttpProxy(
  proxyPort: number,
  targetUrl: string,
  auth?: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port: proxyPort,
        method: 'GET',
        path: targetUrl,
        headers: auth === undefined ? {} : { 'proxy-authorization': auth },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

async function viaConnectProxy(
  proxyPort: number,
  authority: string,
  auth?: string,
): Promise<{ statusLine: string; payload: string }> {
  return new Promise((resolve, reject) => {
    const sock = netConnect(proxyPort, '127.0.0.1', () => {
      const header = auth === undefined ? '' : `Proxy-Authorization: ${auth}\r\n`;
      sock.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${header}\r\n`);
    });
    const chunks: Buffer[] = [];
    sock.on('data', (c: Buffer) => chunks.push(c));
    sock.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const [head, ...rest] = text.split('\r\n\r\n');
      resolve({ statusLine: head.split('\r\n')[0] ?? '', payload: rest.join('\r\n\r\n') });
    });
    sock.on('error', reject);
  });
}

/** The Proxy-Authorization a client sends for a proxy URL with credentials (curl, undici and requests do the same). */
const proxyAuth = (url: string) => {
  const u = new URL(url);
  return `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
};

describe('F-027-T02: Scrolls egress validation and proxy enforcement', () => {
  it('validates Scrolls egressAllow with default-deny and rejects wildcards, metadata, and NERV ports', () => {
    const def = validatePolicy({});
    assert.deepEqual(def.egressAllow, []);

    const valid = validatePolicy({
      egressAllow: ['api.example.com', 'api.example.com:8443', '127.0.0.1:8080', '[::1]:9090'],
    });
    assert.equal(valid.egressAllow?.length, 4);
    assert.deepEqual(parseEgressDestination('API.Example.COM'), { host: 'api.example.com', port: 443 });

    for (const bad of [
      '',
      '*.example.com',
      'https://api.example.com',
      'api.example.com/path',
      'user@api.example.com',
      '169.254.169.254:80',
      'metadata.google.internal',
      '127.0.0.1:4317',
      'localhost:4319',
      'api.example.com:0',
      'api.example.com:70000',
      '[0:0:0:0:0:ffff:169.254.169.254]:80',
      '[::ffff:169.254.169.254]:80',
      '[::169.254.169.254]:80',
      '[fe81::1]:80',
      '[fd00:0ec2::254]:80',
      '[0:0:0:0:0:0:0:0]:80',
      '2852039166:80',
      '0251.0376.0251.0376:80',
      '::ffff:169.254.169.254',
    ]) {
      assert.throws(() => validatePolicy({ egressAllow: [bad] }), `Expected rejection for ${bad}`);
    }
    assert.throws(() => validatePolicy({ egressAllow: null as unknown as string[] }));
    assert.throws(() => validatePolicy({ localOnly: null as unknown as string[] }));
  });

  it('enforces default-deny and allowlisted HTTP and CONNECT traffic without leaking to denied servers', async () => {
    const allowedHttp = await startNeutralHttpServer((url, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`allowed:${url}`);
    });
    const deniedHttp = await startNeutralHttpServer((_url, res) => {
      res.writeHead(200);
      res.end('should-never-run');
    });
    const allowedTcp = await startNeutralTcpServer();
    const deniedTcp = await startNeutralTcpServer();

    const emptyProxy = await startEgressProxy({ allowedDestinations: [] });
    const decisions: EgressDecision[] = [];
    const allowProxy = await startEgressProxy({
      allowedDestinations: [`127.0.0.1:${allowedHttp.port}`, `127.0.0.1:${allowedTcp.port}`],
      onDecision: (d) => decisions.push(d),
    });

    try {
      const rEmpty = await viaHttpProxy(
        emptyProxy.port,
        `http://127.0.0.1:${allowedHttp.port}/hello`,
        proxyAuth(emptyProxy.url),
      );
      assert.equal(rEmpty.status, 403);
      assert.equal(allowedHttp.hits(), 0);

      const rAllowed = await viaHttpProxy(
        allowProxy.port,
        `http://127.0.0.1:${allowedHttp.port}/ok`,
        proxyAuth(allowProxy.url),
      );
      assert.equal(rAllowed.status, 200);
      assert.equal(rAllowed.body, 'allowed:/ok');
      assert.equal(allowedHttp.hits(), 1);

      const rDenied = await viaHttpProxy(
        allowProxy.port,
        `http://127.0.0.1:${deniedHttp.port}/secret`,
        proxyAuth(allowProxy.url),
      );
      assert.equal(rDenied.status, 403);
      assert.equal(deniedHttp.hits(), 0, 'denied HTTP server must receive zero traffic');

      const cAllowed = await viaConnectProxy(
        allowProxy.port,
        `127.0.0.1:${allowedTcp.port}`,
        proxyAuth(allowProxy.url),
      );
      assert.match(cAllowed.statusLine, /^HTTP\/1\.1 200/);
      assert.equal(cAllowed.payload, 'OK');
      assert.equal(allowedTcp.hits(), 1);

      const cDenied = await viaConnectProxy(allowProxy.port, `127.0.0.1:${deniedTcp.port}`, proxyAuth(allowProxy.url));
      assert.match(cDenied.statusLine, /^HTTP\/1\.1 403/);
      assert.equal(deniedTcp.hits(), 0, 'denied TCP server must receive zero traffic');

      assert.equal(decisions.filter((d) => !d.allowed).length, 2);
      assert.equal(decisions.filter((d) => d.allowed).length, 2);
    } finally {
      await emptyProxy.close();
      await allowProxy.close();
      await allowedHttp.close();
      await deniedHttp.close();
      await allowedTcp.close();
      await deniedTcp.close();
    }
  });

  it('blocks HTTP redirects to denied destinations and metadata addresses', async () => {
    const denied = await startNeutralHttpServer((_url, res) => {
      res.writeHead(200);
      res.end('leaked');
    });
    const redirector = await startNeutralHttpServer((url, res) => {
      if (url === '/to-denied') {
        res.writeHead(302, { location: `http://127.0.0.1:${denied.port}/steal` });
        res.end();
        return;
      }
      if (url === '/to-metadata') {
        res.writeHead(301, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (url === '/to-ftp') {
        res.writeHead(302, { location: `ftp://127.0.0.1:${redirector.port}/file` });
        res.end();
        return;
      }
      res.writeHead(302, { location: '/final' });
      res.end();
    });
    const proxy = await startEgressProxy({
      allowedDestinations: [`127.0.0.1:${redirector.port}`],
    });
    try {
      const r1 = await viaHttpProxy(proxy.port, `http://127.0.0.1:${redirector.port}/to-denied`, proxyAuth(proxy.url));
      assert.equal(r1.status, 403);
      assert.equal(r1.headers['x-nerv-egress-denied'], 'redirect');
      assert.equal(denied.hits(), 0);

      const r2 = await viaHttpProxy(
        proxy.port,
        `http://127.0.0.1:${redirector.port}/to-metadata`,
        proxyAuth(proxy.url),
      );
      assert.equal(r2.status, 403);
      assert.equal(r2.headers['x-nerv-egress-denied'], 'redirect');

      const rFtp = await viaHttpProxy(proxy.port, `http://127.0.0.1:${redirector.port}/to-ftp`, proxyAuth(proxy.url));
      assert.equal(rFtp.status, 403);
      assert.equal(rFtp.headers['x-nerv-egress-denied'], 'redirect');

      const r3 = await viaHttpProxy(proxy.port, `http://127.0.0.1:${redirector.port}/to-self`, proxyAuth(proxy.url));
      assert.equal(r3.status, 302);
    } finally {
      await proxy.close();
      await redirector.close();
      await denied.close();
    }
  });

  it('loopback policy: explicit by default, never for data-derived hosts, any only through a test lookup (F-143-T02 review)', async () => {
    const allow = ['127.0.0.1:8080', 'localhost:8080', '[::1]:8080', 'images.test:8080', 'private.test:8080'].map(
      parseEgressDestination,
    );
    const lookup = async (host: string) => [{ address: host === 'private.test' ? '10.0.0.7' : '127.0.0.1', family: 4 }];
    // Existing callers keep the explicit-loopback exemption.
    assert.equal((await resolveAndValidateEgressTarget('127.0.0.1', 8080, allow, lookup)).ok, true);
    assert.equal((await resolveAndValidateEgressTarget('localhost', 8080, allow, lookup)).ok, true);
    assert.equal((await resolveAndValidateEgressTarget('images.test', 8080, allow, lookup)).ok, false);
    // 'never': a destination taken from outside data never reaches loopback, even when named explicitly.
    for (const host of ['127.0.0.1', 'localhost', '[::1]', 'images.test']) {
      const r = await resolveAndValidateEgressTarget(host, 8080, allow, lookup, 'never');
      assert.equal(r.ok, false, `${host} refused`);
    }
    // 'any': a test lookup may map a name to loopback; private ranges stay blocked.
    assert.equal((await resolveAndValidateEgressTarget('images.test', 8080, allow, lookup, 'any')).ok, true);
    assert.equal((await resolveAndValidateEgressTarget('private.test', 8080, allow, lookup, 'any')).ok, false);
  });

  it('blocks DNS rebinding across IPv4, IPv4-mapped IPv6, NAT64, 6to4, and non-canonical IPv6', async () => {
    for (const [ip, allowLoopback] of [
      ['169.254.169.254', true],
      ['10.0.0.1', true],
      ['192.168.1.1', true],
      ['fe80::1', true],
      ['fe81::1', true],
      ['0:0:0:0:0:ffff:169.254.169.254', true],
      ['::169.254.169.254', true],
      ['64:ff9b::169.254.169.254', false],
      ['2002:a9fe:a9fe::1', false],
      ['0:0:0:0:0:ffff:127.0.0.1', false],
      ['0:0::1', false],
      ['127.0.0.1', false],
    ] as const) {
      assert.ok(isBlockedEgressIp(ip, allowLoopback), `Expected ${ip} (allowLoopback=${allowLoopback}) to be blocked`);
    }
    assert.equal(isBlockedEgressIp('127.0.0.1', true), null);
    assert.equal(isBlockedEgressIp('0:0:0:0:0:0:0:1', true), null);

    const localTarget = await startNeutralHttpServer((_u, res) => {
      res.writeHead(200);
      res.end('rebound');
    });
    const proxy = await startEgressProxy({
      allowedDestinations: [
        `rebind.example:${localTarget.port}`,
        `rebind6.example:${localTarget.port}`,
        `meta.example:80`,
      ],
      lookup: async (host) => {
        if (host === 'rebind.example') return [{ address: '127.0.0.1', family: 4 }];
        if (host === 'rebind6.example') return [{ address: '0:0:0:0:0:ffff:127.0.0.1', family: 6 }];
        if (host === 'meta.example') return [{ address: '169.254.169.254', family: 4 }];
        return [];
      },
    });
    try {
      const r1 = await viaHttpProxy(proxy.port, `http://rebind.example:${localTarget.port}/`, proxyAuth(proxy.url));
      assert.equal(r1.status, 403);
      assert.equal(localTarget.hits(), 0);

      const c6 = await viaConnectProxy(proxy.port, `rebind6.example:${localTarget.port}`, proxyAuth(proxy.url));
      assert.match(c6.statusLine, /^HTTP\/1\.1 403/);
      assert.equal(localTarget.hits(), 0);

      const r2 = await viaHttpProxy(proxy.port, 'http://meta.example:80/latest/meta-data/', proxyAuth(proxy.url));
      assert.equal(r2.status, 403);
    } finally {
      await proxy.close();
      await localTarget.close();
    }
  });

  it('does not dial upstream when CONNECT client aborts during DNS lookup', async () => {
    const target = await startNeutralTcpServer();
    let releaseLookup!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const proxy = await startEgressProxy({
      allowedDestinations: [`slow.example:${target.port}`],
      lookup: async () => {
        await lookupGate;
        return [{ address: '93.184.216.34', family: 4 }];
      },
    });
    try {
      await new Promise<void>((resolve) => {
        const sock = netConnect(proxy.port, '127.0.0.1', () => {
          sock.write(`CONNECT slow.example:${target.port} HTTP/1.1\r\nHost: slow.example:${target.port}\r\n\r\n`);
          setTimeout(() => {
            sock.destroy();
            resolve();
          }, 20);
        });
      });
      releaseLookup();
      await new Promise((resolve) => setTimeout(resolve, 40));
      assert.equal(target.hits(), 0);
    } finally {
      await proxy.close();
      await target.close();
    }
  });

  it('fails closed when sandbox binary is missing or when EVA-03 is given egress destinations', async () => {
    await assert.rejects(
      () =>
        runEvaJob({
          jobId: 'missing-sandbox',
          evaClass: 'eva-01',
          command: process.execPath,
          args: ['-e', 'process.exit(0)'],
          sandboxExecPath: '/nonexistent/sandbox-exec',
          bwrapPath: '/nonexistent/bwrap',
          scrollsEgressAllow: [],
        }),
      EvaSandboxUnavailableError,
    );

    if (isDarwinWithSandbox) {
      await assert.rejects(
        () =>
          runEvaJob({
            jobId: 'eva03-egress',
            evaClass: 'eva-03',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
            scrollsEgressAllow: ['api.example.com'],
          }),
        /has no network/,
      );
      await assert.rejects(
        () =>
          runEvaJob({
            jobId: 'eva02-raw-bypass',
            evaClass: 'eva-02',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
            egress: { anyHost: [443] },
            scrollsEgressAllow: ['api.example.com'],
          }),
        /cannot be combined with raw egress/,
      );
    }
    if (process.platform === 'linux' && existsSync('/usr/bin/bwrap')) {
      await assert.rejects(
        () =>
          runEvaJob({
            jobId: 'linux-eva01-egress',
            evaClass: 'eva-01',
            command: process.execPath,
            args: ['-e', 'process.exit(0)'],
            scrollsEgressAllow: [],
          }),
        EvaSandboxUnavailableError,
      );
    }
  });

  it(
    'join: EVA-01 sandbox enforces Scrolls egressAllow from scrolls.json for proxy, direct sockets, and DNS',
    { skip: !isDarwinWithSandbox },
    async () => {
      const home = mkdtempSync(join(tmpdir(), 'nerv-scrolls-egress-'));
      const allowed = await startNeutralHttpServer((_u, res) => {
        res.writeHead(200);
        res.end('ok-from-allowed');
      });
      const denied = await startNeutralHttpServer((_u, res) => {
        res.writeHead(200);
        res.end('should-never-reach');
      });
      try {
        const scrollsPath = join(home, 'scrolls.json');
        writeFileSync(scrollsPath, JSON.stringify({ egressAllow: [`127.0.0.1:${allowed.port}`] }), { mode: 0o600 });
        chmodSync(scrollsPath, 0o600);
        const scrolls = readScrolls(home);

        const script = [
          'const http = require("node:http"), net = require("node:net"), dns = require("node:dns");',
          'const proxy = new URL(process.env.HTTP_PROXY);',
          // B-378-T04: as curl does for a proxy URL with credentials.
          'const auth = "Basic " + Buffer.from(decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password)).toString("base64");',
          'const out = {};',
          'function getViaProxy(target) {',
          '  return new Promise((res) => {',
          '    const req = http.request({ host: proxy.hostname, port: Number(proxy.port), path: target, method: "GET", headers: { "proxy-authorization": auth } }, (r) => {',
          '      let b = ""; r.on("data", (c) => b += c); r.on("end", () => res({ status: r.statusCode, body: b }));',
          '    });',
          '    req.on("error", (e) => res({ err: e.code || e.message }));',
          '    req.end();',
          '  });',
          '}',
          'function directSocket(port) {',
          '  return new Promise((res) => {',
          '    const s = net.connect(port, "127.0.0.1");',
          '    s.on("connect", () => { s.destroy(); res("CONNECTED"); });',
          '    s.on("error", (e) => res("DENIED:" + e.code));',
          '  });',
          '}',
          'function dnsProbe() {',
          '  return new Promise((res) => {',
          '    dns.lookup("example.com", (e) => res(e ? "DENIED:" + e.code : "RESOLVED"));',
          '  });',
          '}',
          `(async () => {`,
          `  out.allowed = await getViaProxy("http://127.0.0.1:${allowed.port}/hi");`,
          `  out.deniedProxy = await getViaProxy("http://127.0.0.1:${denied.port}/bye");`,
          `  out.directDenied = await directSocket(${denied.port});`,
          `  out.dns = await dnsProbe();`,
          '  console.log(JSON.stringify(out));',
          '})();',
        ].join('\n');

        const confined = await runEvaJob({
          jobId: 'scrolls-join-confined',
          evaClass: 'eva-01',
          command: process.execPath,
          args: ['-e', script],
          timeoutMs: 15_000,
          nervStateDir: home,
          scrollsEgressAllow: scrolls.policy.egressAllow,
        });
        assert.equal(confined.exitCode, 0, confined.stderr);
        const parsed = JSON.parse(confined.stdout.trim()) as {
          allowed: { status: number; body: string };
          deniedProxy: { status: number };
          directDenied: string;
          dns: string;
        };
        assert.equal(parsed.allowed.status, 200);
        assert.equal(parsed.allowed.body, 'ok-from-allowed');
        assert.equal(parsed.deniedProxy.status, 403);
        assert.match(parsed.directDenied, /^DENIED:/);
        assert.match(parsed.dns, /^DENIED:/);
        assert.equal(denied.hits(), 0, 'denied server must receive zero traffic from confined EVA-01');

        // Prove through the unconfined fixture that Seatbelt is what blocked the direct socket.
        const unconfined = await runEvaJob({
          jobId: 'scrolls-join-unconfined',
          evaClass: 'eva-01',
          command: process.execPath,
          args: ['-e', script],
          timeoutMs: 15_000,
          sandboxExecPath: UNCONFINED,
          nervStateDir: home,
          scrollsEgressAllow: scrolls.policy.egressAllow,
        });
        assert.equal(unconfined.exitCode, 0, unconfined.stderr);
        const unconfinedParsed = JSON.parse(unconfined.stdout.trim()) as { directDenied: string };
        assert.equal(unconfinedParsed.directDenied, 'CONNECTED');
      } finally {
        await allowed.close();
        await denied.close();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe("B-378-T04: an EVA run's egress proxy answers only the run that holds its token", () => {
  it('refuses a request without the token, with a wrong one or a malformed one; the right one passes', async () => {
    const seen: (string | undefined)[] = [];
    const allowed = await startNeutralHttpServer((_u, res) => {
      res.writeHead(200);
      res.end('ok');
    });
    allowed.server.prependListener('request', (req) => seen.push(req.headers['proxy-authorization']));
    const tcp = await startNeutralTcpServer();
    const decisions: EgressDecision[] = [];
    const proxy = await startEgressProxy({
      allowedDestinations: [`127.0.0.1:${allowed.port}`, `127.0.0.1:${tcp.port}`],
      onDecision: (d) => decisions.push(d),
    });
    const other = await startEgressProxy({ allowedDestinations: [] });
    try {
      const u = new URL(proxy.url);
      assert.equal(u.hostname, '127.0.0.1');
      assert.ok(u.password.length >= 32, 'the URL carries a token made for this run');
      assert.notEqual(new URL(other.url).password, u.password, 'each run has its own token');
      const right = proxyAuth(proxy.url);
      const target = `http://127.0.0.1:${allowed.port}/x`;
      const authority = `127.0.0.1:${tcp.port}`;
      const wrong = [
        undefined,
        `Basic ${Buffer.from(`${u.username}:wrong-token-wrong-token-wrong-token`).toString('base64')}`,
        proxyAuth(other.url),
        `Bearer ${decodeURIComponent(u.password)}`,
        'Basic !!!not-base64!!!',
        `Basic ${Buffer.from('no-colon').toString('base64')}`,
        `Basic ${Buffer.from(`someone:${decodeURIComponent(u.password)}`).toString('base64')}`,
        'Basic',
        `Basic ${'A'.repeat(8000)}`,
      ];
      for (const auth of wrong) {
        const r = await viaHttpProxy(proxy.port, target, auth);
        assert.equal(r.status, 407, `HTTP with ${String(auth).slice(0, 30)}`);
        assert.ok(!r.body.includes(decodeURIComponent(u.password)), 'the refusal never shows the token');
        const c = await viaConnectProxy(proxy.port, authority, auth);
        assert.match(c.statusLine, /^HTTP\/1\.1 407/, `CONNECT with ${String(auth).slice(0, 30)}`);
      }
      assert.equal(allowed.hits(), 0, 'nothing reached the allowed server without the token');
      assert.equal(tcp.hits(), 0);
      assert.ok(decisions.length >= wrong.length * 2 && decisions.every((d) => !d.allowed));

      const ok = await viaHttpProxy(proxy.port, target, right);
      assert.equal(ok.status, 200);
      assert.equal(ok.body, 'ok');
      assert.deepEqual(seen, [undefined], 'the token is not forwarded upstream');
      const c = await viaConnectProxy(proxy.port, authority, right);
      assert.match(c.statusLine, /^HTTP\/1\.1 200/);
      assert.equal(c.payload, 'OK');
    } finally {
      await proxy.close();
      await other.close();
      await allowed.close();
      await tcp.close();
    }
  });
});
