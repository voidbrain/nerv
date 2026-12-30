// F-229: a url MCP server that requires a bearer token (Grover's hub since its B-031), across the join. The fake hub
// below keeps Grover's contract as #164 (B-031-T02) ships it: /mcp reads `Authorization: Bearer <token>` (or the
// dashboard's cookie), and answers 401 with {error, reason: 'missing' | 'wrong'} when the token is absent or unknown.
// Neutral invented data: no real host, tailnet or token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpHttpClient } from '../src/mcp.ts';
import { mcpTokenStamp } from '../src/mcp-token.ts';

const TOKEN = 'invented-hub-token-0123456789abcdefABCDEF';
const TOOLS = [
  {
    name: 'grover_alerts',
    description: 'Open alerts.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
];

/** Grover's hub contract (B-031-T02, #164): the token check before /mcp, then a stateless MCP answer. */
async function tokenHub() {
  const auth: (string | undefined)[] = [];
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => done(raw));
    });
  const s: Server = createServer((req, res) => {
    void (async () => {
      const raw = await body(req);
      auth.push(req.headers.authorization);
      const json = (code: number, value: unknown) => {
        res.statusCode = code;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(value));
      };
      const token = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1] ?? null;
      if (token !== TOKEN)
        return json(401, {
          error: token
            ? 'this token is not known to the hub: run `npm run hub -- token <name>` on the hub for a new one'
            : 'a Grover token is needed: run `npm run hub -- token <name>` on the hub',
          reason: token ? 'wrong' : 'missing',
        });
      const m = JSON.parse(raw) as { id?: number; method: string };
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const result =
        m.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'grover' } }
          : m.method === 'tools/list'
            ? { tools: TOOLS }
            : { content: [{ type: 'text', text: 'No open alerts.' }] };
      json(200, { jsonrpc: '2.0', id: m.id, result });
    })();
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const port = (s.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    auth,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}

test('the HTTP client sends its bearer on every request; a 401 names the command, never the token (F-229)', async () => {
  const hub = await tokenHub();
  const server = { id: 'grover', url: hub.url };
  try {
    await assert.rejects(
      new McpHttpClient(server).listTools(),
      /^Error: MCP server 127\.0\.0\.1:\d+ needs a token \(HTTP 401\): set it with nerv tools token grover\.$/,
    );
    const wrong = 'invented-wrong-token-0123456789';
    const refused = await new McpHttpClient(server, 10_000, 110_000, wrong).listTools().then(
      () => assert.fail('a wrong token lists nothing'),
      (e: Error) => e.message,
    );
    assert.match(
      refused,
      /refused the token NERV holds for grover \(HTTP 401\): set a new one with nerv tools token grover/,
    );
    assert.ok(!refused.includes(wrong), 'the token is not in the message');

    hub.auth.length = 0;
    const c = new McpHttpClient(server, 10_000, 110_000, TOKEN);
    assert.deepEqual(
      (await c.listTools()).map((t) => t.name),
      ['grover_alerts'],
    );
    assert.equal((await c.callTool('grover_alerts', {})).text, 'No open alerts.');
    // initialize, notifications/initialized, tools/list, tools/call: each one carried it.
    assert.deepEqual(hub.auth, Array(4).fill(`Bearer ${TOKEN}`));
  } finally {
    await hub.close();
  }
});

/** A hub that asks for a token, a home of its own, and the CLI started as a person starts it. */
async function hubAndHome() {
  const hub = await tokenHub();
  const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-token-'));
  const run = (file: string, args: string[], input?: string) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) => {
      const child = execFile(
        process.execPath,
        [file, ...args],
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
        (e, stdout, stderr) => done({ status: e ? Number(e.code ?? 1) : 0, stdout, stderr }),
      );
      child.stdin!.end(input ?? '');
    });
  const cli = (...a: string[]) => run('src/cli.ts', a);
  const everything: string[] = [];
  const seen = <T extends { stdout: string; stderr: string }>(r: T) => (everything.push(r.stdout, r.stderr), r);
  const end = async () => {
    await hub.close();
    rmSync(home, { recursive: true, force: true });
  };
  return { hub, home, run, cli, everything, seen, end };
}
const neverPrinted = (texts: readonly string[]) =>
  assert.ok(
    texts.every((t) => !t.includes(TOKEN)),
    'the token is never printed',
  );

test(
  'across the join: a missing token is said plainly, one command stores it privately, the CLI and the tools process then list Grover (F-229)',
  { timeout: 60000 },
  async () => {
    const { hub, home, run, cli, everything, seen, end } = await hubAndHome();
    try {
      assert.equal((await cli('init')).status, 0);
      assert.equal((await cli('tools', 'add', 'grover', hub.url)).status, 0);

      // No token yet: the listing (and so doctor's MCP check, which reads the same) says what to run.
      assert.match(
        seen(await cli('tools')).stdout,
        /could not list its tools: MCP server 127\.0\.0\.1:\d+ needs a token \(HTTP 401\): set it with nerv tools token grover/,
      );
      assert.match(seen(await cli('tools', 'token', 'grover', 'status')).stdout, /^grover token: not set$/m);

      // A malformed token is refused and nothing is saved.
      const bad = seen(await run('src/cli.ts', ['tools', 'token', 'grover', '--stdin'], 'two words\n'));
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /does not look like a token/);
      assert.match(seen(await cli('tools', 'token', 'grover', 'status')).stdout, /not set/);

      const set = seen(await run('src/cli.ts', ['tools', 'token', 'grover', '--stdin'], `${TOKEN}\n`));
      assert.equal(set.status, 0, set.stderr);
      assert.match(set.stdout, /private key store.*sent only to 127\.0\.0\.1:\d+\. grover token: set\./);

      // Kept outside config.json, readable only by the owner.
      assert.ok(!readFileSync(join(home, 'config.json'), 'utf8').includes(TOKEN));
      const [file] = readdirSync(join(home, 'mcp-tokens'));
      const tokenFile = join(home, 'mcp-tokens', file!);
      // Windows keeps no POSIX file modes (as test/device-pairing.test.ts).
      if (process.platform !== 'win32') assert.equal(statSync(tokenFile).mode & 0o777, 0o600);

      assert.match(seen(await cli('tools')).stdout, /grover · http:\/\/127\.0\.0\.1:\d+\/mcp · 1 tool\(s\)/);
      // The service's tools process (Grover reads, the alert poller, doctor) reads the same token.
      const listed = JSON.parse(seen(await run('src/tools-process.ts', [home, '--list'])).stdout) as {
        server: string;
        tools?: { name: string; fingerprint: string }[];
      }[];
      assert.deepEqual(listed, [
        { server: 'grover', tools: [{ ...TOOLS[0], fingerprint: listed[0]!.tools![0]!.fingerprint }] },
      ]);

      // The dashboard's regrant (the service, not the CLI) sends it too.
      assert.equal((await cli('tools', 'grant', 'grover/grover_alerts')).status, 0);
      const { Runtime } = await import('../src/runtime.ts');
      const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      try {
        await r.ready();
        assert.deepEqual((await r.regrantTools()).errors, []);
      } finally {
        await r.close();
      }

      // A token set again: the service's tools process opens a new connection for it (the file's time is the key).
      const before = mcpTokenStamp(home, { id: 'grover', url: hub.url });
      await new Promise((d) => setTimeout(d, 20));
      seen(await run('src/cli.ts', ['tools', 'token', 'grover', '--stdin'], `${TOKEN}\n`));
      assert.notEqual(mcpTokenStamp(home, { id: 'grover', url: hub.url }), before);

      // A token file others can read: modules lists the server with the fix, never stops (no file modes on Windows).
      if (process.platform !== 'win32') {
        chmodSync(tokenFile, 0o644);
        const modules = seen(await cli('modules'));
        assert.equal(modules.status, 0, modules.stderr);
        assert.match(seen(await cli('tools')).stdout, /The token file for grover must be private: chmod 600 /);
        chmodSync(tokenFile, 0o600);
      }

      neverPrinted(everything);
    } finally {
      await end();
    }
  },
);

test(
  'across the join: a token goes to no other host, and goes with its server; a command server takes none (F-229)',
  { timeout: 60000 },
  async () => {
    const { hub, home, run, cli, everything, seen, end } = await hubAndHome();
    try {
      assert.equal((await cli('init')).status, 0);
      assert.equal((await cli('tools', 'add', 'grover', hub.url)).status, 0);
      const set = seen(await run('src/cli.ts', ['tools', 'token', 'grover', '--stdin'], `${TOKEN}\n`));
      assert.equal(set.status, 0, set.stderr);
      assert.equal(readdirSync(join(home, 'mcp-tokens')).length, 1);

      // Re-pointed at another host, the server has no token there: it is never sent to the new host.
      assert.equal((await cli('tools', 'add', 'grover', `http://localhost:${hub.port}/mcp`)).status, 0);
      hub.auth.length = 0;
      assert.match(seen(await cli('tools')).stdout, /localhost:\d+ needs a token/);
      assert.ok(hub.auth.every((a) => a === undefined));

      // Removing the server removes every token kept for it.
      assert.match((await cli('tools', 'remove', 'grover')).stdout, /removed, with its grants and token/);
      assert.deepEqual(readdirSync(join(home, 'mcp-tokens')), []);

      // A command server takes no token.
      assert.equal((await cli('tools', 'add', 'files', 'node', '-e', '0')).status, 0);
      assert.match(seen(await cli('tools', 'token', 'files', 'status')).stderr, /for a server added by URL/);

      neverPrinted(everything);
    } finally {
      await end();
    }
  },
);
