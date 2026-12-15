import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { OpenverseBusyError, OpenverseClient } from '../src/openverse.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';

/** F-143-T02: a fake Openverse server with invented results; every request reaches it through the egress proxy. */

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function result(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: `Piatto di prova ${id}`,
    foreign_landing_url: `https://example.org/photos/${id}`,
    url: `https://images.example.org/${id}.png`,
    creator: 'Autore Inventato',
    license: 'by-sa',
    license_version: '4.0',
    license_url: 'https://creativecommons.org/licenses/by-sa/4.0/',
    attribution: `"Piatto di prova ${id}" by Autore Inventato is licensed under CC BY-SA 4.0.`,
    ...extra,
  };
}

/** Test-only egress hook: invented image hosts resolve to the local fake server. */
const TEST_IMAGE_EGRESS = {
  lookup: async () => [{ address: '127.0.0.1', family: 4 }],
  loopback: 'any',
} as const;

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

async function listen(handler: Handler, tls?: { key: string; cert: string }) {
  const requests: { url: string; host: string | undefined; auth: string | undefined }[] = [];
  const wrapped = (req: IncomingMessage, res: ServerResponse) => {
    requests.push({ url: req.url ?? '', host: req.headers.host, auth: req.headers.authorization });
    handler(req, res);
  };
  const server = tls ? createHttpsServer(tls, wrapped) : createHttpServer(wrapped);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function json(res: ServerResponse, body: unknown, status = 200, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

describe('Openverse client (F-143-T02)', () => {
  it('searches through the egress proxy and keeps only licensed, attributed results', async () => {
    const fake = await listen((req, res) => {
      json(res, {
        results: [
          result('a1'),
          result('a2', { license: '' }),
          result('a3', { attribution: null }),
          result('a4', { license: 'all-rights-reserved' }),
          result('a5', { license: 'by-nd', license_url: 'https://creativecommons.org/licenses/by-nd/4.0/' }),
          result('a6', { license: 'cc0', license_url: 'https://creativecommons.org/publicdomain/zero/1.0/' }),
          ...['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8'].map((id) => result(id)),
        ],
      });
    });
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` });
      const found = await client.search('  ragù alla bolognese ');
      assert.ok(found.length <= 8, 'at most 8 candidates');
      assert.deepEqual(
        found.map((c) => c.id),
        ['a1', 'a5', 'a6', 'b1', 'b2', 'b3'],
      );
      assert.deepEqual(found[0], {
        id: 'a1',
        title: 'Piatto di prova a1',
        thumbnail: '/api/openverse/thumbnails/a1',
        sourceUrl: 'https://example.org/photos/a1',
        license: 'by-sa',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
        creator: 'Autore Inventato',
        attribution: '"Piatto di prova a1" by Autore Inventato is licensed under CC BY-SA 4.0.',
        tainted: true,
      });
      for (const c of found) assert.ok(!c.thumbnail.includes('://'), 'no third-party URL in a candidate thumbnail');
      const url = new URL(fake.requests[0]!.url, 'http://x');
      assert.equal(url.pathname, '/v1/images/');
      assert.equal(url.searchParams.get('q'), 'ragù alla bolognese');
      assert.equal(url.searchParams.get('license'), 'by,by-sa,by-nd,by-nc,by-nc-sa,by-nc-nd,cc0,pdm');
      assert.equal(fake.requests[0]!.auth, undefined, 'anonymous by default');
      await assert.rejects(() => client.search('   '), /empty/i);
    } finally {
      await fake.close();
    }
  });

  it('sends an optional client token from private configuration', async () => {
    const fake = await listen((_req, res) => json(res, { results: [] }));
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}`, token: 'invented-token' });
      assert.deepEqual(await client.search('pasta'), []);
      assert.equal(fake.requests[0]!.auth, 'Bearer invented-token');
    } finally {
      await fake.close();
    }
  });

  it('respects 429 and Retry-After without retrying, then calls again once it passes', async () => {
    let busy = true;
    const fake = await listen((_req, res) => {
      if (busy) json(res, { detail: 'throttled' }, 429, { 'retry-after': '120' });
      else json(res, { results: [result('c1')] });
    });
    let now = 1_000_000;
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}`, now: () => now });
      const err = await client.search('pane').catch((e: unknown) => e);
      assert.ok(err instanceof OpenverseBusyError);
      assert.equal(err.retryAfterSeconds, 120);
      assert.match(err.message, /Openverse is busy, try again later/);
      await assert.rejects(() => client.search('pane'), OpenverseBusyError);
      assert.equal(fake.requests.length, 1, 'no request while Retry-After lasts');
      busy = false;
      now += 121_000;
      assert.deepEqual(
        (await client.search('pane')).map((c) => c.id),
        ['c1'],
      );
      assert.equal(fake.requests.length, 2);
    } finally {
      await fake.close();
    }
  });

  it('caches a thumbnail for 30 minutes and serves only ids from a search', async () => {
    const fake = await listen((req, res) => {
      if (req.url?.startsWith('/v1/images/?')) return json(res, { results: [result('d1')] });
      if (req.url === '/v1/images/d1/thumb/') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(PNG);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    let now = 5_000_000;
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}`, now: () => now });
      await assert.rejects(() => client.thumbnail('d1'), /not from a recent search/);
      await client.search('torta');
      const first = await client.thumbnail('d1');
      assert.equal(first.mime, 'image/png');
      assert.deepEqual(first.bytes, PNG);
      await client.thumbnail('d1');
      assert.equal(fake.requests.filter((r) => r.url.endsWith('/thumb/')).length, 1, 'served from the cache');
      now += 31 * 60_000;
      await assert.rejects(() => client.thumbnail('d1'), /not from a recent search/);
    } finally {
      await fake.close();
    }
  });

  it('downloads the full image only on an explicit call, through the proxy, with size and type limits', async () => {
    const image = await listen((req, res) => {
      if (req.url === '/ok.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end(PNG);
      } else if (req.url === '/fake.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        res.end('<html>not an image</html>');
      } else {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        res.end(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(5 * 1024 * 1024)]));
      }
    });
    // The test lookup maps an invented name to the local fake: a real 127.0.0.1 image URL is refused (see below).
    const imageBase = `http://images.test:${image.port}`;
    const api = await listen((_req, res) =>
      json(res, {
        results: [
          result('e1', { url: `${imageBase}/ok.png` }),
          result('e2', { url: `${imageBase}/fake.png` }),
          result('e3', { url: `${imageBase}/big.jpg` }),
        ],
      }),
    );
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${api.port}`, imageEgress: TEST_IMAGE_EGRESS });
      await client.search('lasagne');
      assert.equal(image.requests.length, 0, 'search never downloads a full image');
      const ok = await client.download('e1');
      assert.equal(ok.mime, 'image/png');
      assert.deepEqual(ok.bytes, PNG);
      assert.equal(ok.candidate.license, 'by-sa');
      assert.equal(image.requests[0]!.host, `images.test:${image.port}`);
      await assert.rejects(() => client.download('e2'), /not a JPEG, PNG or WebP/);
      await assert.rejects(() => client.download('e3'), /5 MiB/);
      await assert.rejects(() => client.download('zz'), /not from a recent search/);
    } finally {
      await api.close();
      await image.close();
    }
  });

  it('reaches an HTTPS Openverse through a CONNECT tunnel of the egress proxy', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'nerv-openverse-tls-'));
    try {
      try {
        execFileSync(
          'openssl',
          [
            'req',
            '-x509',
            '-newkey',
            'ec',
            '-pkeyopt',
            'ec_paramgen_curve:prime256v1',
            '-nodes',
            '-subj',
            '/CN=127.0.0.1',
            '-addext',
            'subjectAltName=IP:127.0.0.1',
            '-days',
            '1',
            '-keyout',
            join(dir, 'key.pem'),
            '-out',
            join(dir, 'cert.pem'),
          ],
          { stdio: 'ignore' },
        );
      } catch {
        t.skip('openssl is not available');
        return;
      }
      const tls = {
        key: readFileSync(join(dir, 'key.pem'), 'utf8'),
        cert: readFileSync(join(dir, 'cert.pem'), 'utf8'),
      };
      const fake = await listen((_req, res) => json(res, { results: [result('f1')] }), tls);
      try {
        // The CA is trusted only on the tunnelled socket: a request that bypassed the proxy would fail the handshake.
        const client = new OpenverseClient({ baseUrl: `https://127.0.0.1:${fake.port}`, ca: tls.cert });
        assert.deepEqual(
          (await client.search('focaccia')).map((c) => c.id),
          ['f1'],
        );
      } finally {
        await fake.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('gives a bounded error when Openverse is slow', async () => {
    const fake = await listen(() => {
      /* never answers */
    });
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}`, timeoutMs: 200 });
      await assert.rejects(() => client.search('minestrone'), /timed out|abort/i);
    } finally {
      await fake.close();
    }
  });
  it('the join: the server serves a searched thumbnail same-origin and nothing else', async () => {
    const fake = await listen((req, res) => {
      if (req.url?.startsWith('/v1/images/?')) return json(res, { results: [result('g1')] });
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
    });
    const openverse = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` });
    const store = Object.assign(new Store(':memory:'), { openverse });
    const token = 'a'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const get = (path: string, auth = true) =>
      fetch(`${origin}${path}`, auth ? { headers: { authorization: `Bearer ${token}` } } : {});
    try {
      const [candidate] = await openverse.search('gnocchi');
      assert.equal((await get(candidate!.thumbnail, false)).status, 401);
      const ok = await get(candidate!.thumbnail);
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await ok.arrayBuffer()), PNG);
      assert.equal((await get('/api/openverse/thumbnails/zz9')).status, 404);
    } finally {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      store.close();
      await fake.close();
    }
  });
  it('security review: refuses image URLs on IP literals, localhost and private or link-local hosts', async () => {
    const bad = [
      'http://127.0.0.1:11434/api/pull',
      'http://localhost:8080/x.png',
      'http://LOCALHOST./x.png',
      'http://foo.localhost/x.png',
      'http://10.0.0.5/x.png',
      'http://192.168.1.2/x.png',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::1]/x.png',
      'http://[fc00::1]/x.png',
      'http://2130706433/x.png',
      'http://0x7f.1/x.png',
      'http://93.184.216.34/x.png',
      'ftp://images.example.org/x.png',
      'javascript:alert(1)',
    ];
    const fake = await listen((_req, res) =>
      json(res, { results: [...bad.map((url, i) => result(`s${i}`, { url })), result('ok1')] }),
    );
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` });
      assert.deepEqual(
        (await client.search('risotto')).map((c) => c.id),
        ['ok1'],
      );
      for (let i = 0; i < bad.length; i++)
        await assert.rejects(() => client.download(`s${i}`), /not from a recent search/);
    } finally {
      await fake.close();
    }
  });

  it('security review: a download never reaches loopback or a private address through DNS', async () => {
    const image = await listen((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
    });
    const api = await listen((_req, res) =>
      json(res, { results: [result('h1', { url: `http://images.test:${image.port}/ok.png` })] }),
    );
    try {
      for (const address of ['127.0.0.1', '10.0.0.9', '169.254.169.254']) {
        // No loopback exemption: only the test hook's 'any' lets the fake be reached.
        const client = new OpenverseClient({
          baseUrl: `http://127.0.0.1:${api.port}`,
          imageEgress: { lookup: async () => [{ address, family: 4 }] },
        });
        await client.search('polenta');
        await assert.rejects(() => client.download('h1'), /HTTP 403|refused|blocked/i, address);
      }
      assert.equal(image.requests.length, 0, 'the local image server was never reached');
    } finally {
      await api.close();
      await image.close();
    }
  });

  it('security review: keeps only http(s) source and licence URLs', async () => {
    const fake = await listen((_req, res) =>
      json(res, {
        results: [
          result('u1', { foreign_landing_url: 'javascript:alert(1)' }),
          result('u2', { foreign_landing_url: 'data:text/html,<script>alert(1)</script>' }),
          result('u3', { license_url: 'javascript:alert(1)' }),
          result('u4', { license_url: 'data:text/html,x' }),
          result('u5'),
        ],
      }),
    );
    try {
      const found = await new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` }).search('tiramisù');
      assert.deepEqual(
        found.map((c) => [c.id, c.sourceUrl]),
        [
          ['u1', ''],
          ['u2', ''],
          ['u5', 'https://example.org/photos/u5'],
        ],
        'a bad source URL is dropped; a bad licence URL drops the candidate, which needs one',
      );
    } finally {
      await fake.close();
    }
  });

  it('security review: caps title, creator and attribution and strips control characters', async () => {
    const long = 'x'.repeat(1000);
    const fake = await listen((_req, res) =>
      json(res, {
        results: [
          result('t1', {
            title: 'Pasta\u0000 al\u001b[31m forno‮\nfine',
            creator: long,
            attribution: `Autore\r\nInventato ${long}`,
          }),
        ],
      }),
    );
    try {
      const [c] = await new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` }).search('pasta');
      assert.equal(c!.title, 'Pasta al [31m forno fine');
      assert.equal(c!.creator.length, 300);
      assert.equal(c!.attribution.length, 300);
      assert.ok(c!.attribution.startsWith('Autore Inventato x'));
      for (const v of [c!.title, c!.creator, c!.attribution]) assert.doesNotMatch(v, /[\p{Cc}‪-‮⁦-⁩]/u);
    } finally {
      await fake.close();
    }
  });

  it('security review: refuses a query over 200 characters before any request', async () => {
    const fake = await listen((_req, res) => json(res, { results: [] }));
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` });
      await assert.rejects(() => client.search('a'.repeat(201)), /longer than 200/);
      assert.equal(fake.requests.length, 0);
      assert.deepEqual(await client.search('a'.repeat(200)), []);
    } finally {
      await fake.close();
    }
  });

  it('security review: keeps at most 120 recent candidates in memory', async () => {
    let n = 0;
    const fake = await listen((_req, res) =>
      json(res, { results: Array.from({ length: 6 }, () => result(`m${n++}`)) }),
    );
    try {
      const client = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` });
      for (let i = 0; i < 25; i++) await client.search(`ricerca ${i}`);
      await assert.rejects(() => client.download('m0'), /not from a recent search/, 'the oldest entry is evicted');
      assert.equal((client as unknown as { recent: Map<string, unknown> }).recent.size, 120);
    } finally {
      await fake.close();
    }
  });

  it('security review: the route answers 404 to a malformed id and 503 while Openverse is busy', async () => {
    let busy = false;
    const fake = await listen((req, res) => {
      if (busy) return json(res, { detail: 'throttled' }, 429, { 'retry-after': '90' });
      if (req.url?.startsWith('/v1/images/?')) return json(res, { results: [result('k1')] });
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG);
    });
    const openverse = new OpenverseClient({ baseUrl: `http://127.0.0.1:${fake.port}` });
    const store = Object.assign(new Store(':memory:'), { openverse });
    const token = 'b'.repeat(32);
    const api = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise<void>((done) => api.listen(0, '127.0.0.1', () => done()));
    const origin = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
    const get = (path: string) => fetch(`${origin}${path}`, { headers: { authorization: `Bearer ${token}` } });
    try {
      const [candidate] = await openverse.search('cannoli');
      for (const bad of [
        '/api/openverse/thumbnails/..%2Fx',
        '/api/openverse/thumbnails/k1%00',
        '/api/openverse/thumbnails/',
      ])
        assert.equal((await get(bad)).status, 404, bad);
      const before = fake.requests.length;
      busy = true;
      await openverse.search('cannoli').catch(() => undefined);
      const answer = await get(candidate!.thumbnail);
      assert.equal(answer.status, 503);
      assert.match(((await answer.json()) as { error: string }).error, /Openverse is busy/);
      assert.equal(fake.requests.length, before + 1, 'no request while Retry-After lasts');
    } finally {
      await new Promise<void>((done) => {
        api.close(() => done());
        api.closeAllConnections();
      });
      store.close();
      await fake.close();
    }
  });
});
