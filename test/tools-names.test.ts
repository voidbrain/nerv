// F-159-T09: `nerv tools --names` prints active MCP server ids, granted tools and coding repository names as JSON
// from config.json alone, with no URL, command, argument, token or path on stdout or stderr, also when config.json
// is invalid. Invented data only; no real host, token or path.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { formatCommandHelp } from '../src/cli-help.ts';
import { writeMcpToken } from '../src/mcp-token.ts';

const cliIn =
  (home: string) =>
  (...a: string[]) =>
    new Promise<{ status: number; stdout: string; stderr: string }>((done) =>
      execFile(
        process.execPath,
        ['src/cli.ts', ...a],
        { env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' }, encoding: 'utf8' },
        (e, stdout, stderr) => done({ status: e ? Number(e.code ?? 1) : 0, stdout, stderr }),
      ),
    );

const repoPath = (root: string, name: string) =>
  process.platform === 'win32' ? `C:\\${root}\\${name}` : `/${root}/${name}`;

const SECRET_URL = 'https://greenhouse-alpha.tail99f1.ts.net/secret-mcp';
const OFF_URL = 'https://dormant-node.tail99f1.ts.net/dormant-mcp';
const SECRET_COMMAND = '/invented-bin/sketch-daemon';
const SECRET_ARGS = ['--vault', '/invented-data/sketch-vault', 'cobalt-arg-77'];
const SECRET_TOKEN = 'invented-bearer-token-9988776655443322';
const ZEBRA_PATH = repoPath('secret-workspace', 'zebra-checkout');
const ALPHA_PATH = repoPath('secret-workspace', 'alpha-checkout');

const FORBIDDEN_PARTS = [
  SECRET_URL,
  'https://',
  'greenhouse-alpha',
  'tail99f1',
  'ts.net',
  'secret-mcp',
  OFF_URL,
  'dormant-node',
  'dormant-mcp',
  SECRET_COMMAND,
  'invented-bin',
  'sketch-daemon',
  '--vault',
  '/invented-data/sketch-vault',
  'invented-data',
  'sketch-vault',
  'cobalt-arg-77',
  SECRET_TOKEN,
  'invented-bearer-token',
  '9988776655443322',
  ZEBRA_PATH,
  ALPHA_PATH,
  'secret-workspace',
  'zebra-checkout',
  'alpha-checkout',
];

function assertNoSecrets(result: { stdout: string; stderr: string }, extra: string[] = []): void {
  const combined = `${result.stdout}\n${result.stderr}`;
  for (const part of [...FORBIDDEN_PARTS, ...extra]) {
    assert.equal(combined.includes(part), false, `unexpected private fragment in output: ${part}`);
  }
}

/** A stand-in HTTP MCP server that counts requests and serves a changed tool description. */
async function countingHub() {
  let requests = 0;
  const s: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      requests++;
      const m = JSON.parse(raw) as { id?: number; method: string };
      if (m.id === undefined) return res.writeHead(202).end();
      const result =
        m.method === 'initialize'
          ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
          : {
              tools: [
                {
                  name: 'read_sensor',
                  description: 'Changed description that would suspend the grant if checked.',
                  inputSchema: { type: 'object', properties: {} },
                },
              ],
            };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const port = (s.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    port,
    requests: () => requests,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}

test('F-159-T09: nothing configured gives empty lists', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-tools-names-empty-'));
  const cli = cliIn(home);
  try {
    const missing = await cli('tools', '--names');
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(missing.stderr, '');
    assert.deepEqual(JSON.parse(missing.stdout), { servers: [], codingRepos: [] });

    writeFileSync(join(home, 'config.json'), '{}\n');
    const empty = await cli('tools', '--names');
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(empty.stderr, '');
    assert.deepEqual(JSON.parse(empty.stdout), { servers: [], codingRepos: [] });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-159-T09: lists active servers, granted tools and codingRepos sorted, no server contacted', async () => {
  const hub = await countingHub();
  const home = mkdtempSync(join(tmpdir(), 'nerv-tools-names-'));
  const cli = cliIn(home);
  const marker = join(home, 'stdio-ran');
  const fp = '0123456789abcdef';
  try {
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        tools: {
          mcp: [
            { id: 'sketch', command: SECRET_COMMAND, args: SECRET_ARGS },
            { id: 'grover', url: SECRET_URL },
            { id: 'dormant', url: OFF_URL, off: true },
            { id: 'hub', url: hub.url },
            {
              id: 'blueprints',
              command: process.execPath,
              args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`],
            },
          ],
          grants: [
            { server: 'grover', tool: 'water_status', effect: 'read', eva: '00', fingerprint: fp },
            { server: 'grover', tool: 'alert_list', effect: 'read', eva: '00', fingerprint: fp },
            { server: 'dormant', tool: 'hidden_tool', effect: 'read', eva: '00', fingerprint: fp },
            // Stale fingerprint: still listed because config.json is read alone without contacting the server.
            { server: 'hub', tool: 'read_sensor', effect: 'read', eva: '00', fingerprint: fp },
            { server: 'blueprints', tool: 'bom_check', effect: 'read', eva: '00', fingerprint: fp },
          ],
        },
        codingRepos: [
          { id: 'zebra-app', localPath: ZEBRA_PATH, defaultBranch: 'main' },
          { id: 'alpha-lib', localPath: ALPHA_PATH, defaultBranch: 'main' },
        ],
      }),
    );
    writeMcpToken(home, { id: 'grover', url: SECRET_URL }, SECRET_TOKEN);

    const res = await cli('tools', '--names');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    assert.deepEqual(JSON.parse(res.stdout), {
      servers: [
        { id: 'blueprints', tools: ['bom_check'] },
        { id: 'grover', tools: ['alert_list', 'water_status'] },
        { id: 'hub', tools: ['read_sensor'] },
        { id: 'sketch', tools: [] },
      ],
      codingRepos: ['alpha-lib', 'zebra-app'],
    });
    assert.equal(hub.requests(), 0, 'no HTTP server is contacted');
    assert.equal(existsSync(marker), false, 'no stdio server is started');
    assertNoSecrets(res, [
      hub.url,
      '127.0.0.1',
      String(hub.port),
      'http://',
      'dormant',
      'hidden_tool',
      marker,
      'stdio-ran',
      home,
    ]);
  } finally {
    await hub.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-159-T09: invalid config.json leaks no URL, command, argument, token or path', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-tools-names-invalid-'));
  const cli = cliIn(home);
  try {
    writeMcpToken(home, { id: 'grover', url: SECRET_URL }, SECRET_TOKEN);
    const invalidConfigs = [
      `{"url":"${SECRET_URL}" BROKEN, "command":"${SECRET_COMMAND}", "args":${JSON.stringify(SECRET_ARGS)}}`,
      `{"token":"${SECRET_TOKEN}" BROKEN, "localPath":${JSON.stringify(ZEBRA_PATH)}}`,
      JSON.stringify({ tools: { mcp: [{ id: 'grover', url: `not-a-url-${SECRET_URL}` }], grants: [] } }),
      JSON.stringify({
        tools: { mcp: [{ id: `BAD_${SECRET_TOKEN}`, command: SECRET_COMMAND, args: SECRET_ARGS }], grants: [] },
      }),
      JSON.stringify({
        codingRepos: [{ id: 'zebra-app', localPath: 'secret-workspace/zebra-checkout', defaultBranch: 'main' }],
      }),
    ];
    for (const raw of invalidConfigs) {
      writeFileSync(join(home, 'config.json'), raw);
      const res = await cli('tools', '--names');
      assert.notEqual(res.status, 0);
      assert.equal(res.stdout, '');
      assert.ok(res.stderr.trim().length > 0);
      assertNoSecrets(res, [home, 'nerv-tools-names-invalid-']);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('F-159-T09: extra arguments are refused and help documents --names', async () => {
  const home = mkdtempSync(join(tmpdir(), 'nerv-tools-names-args-'));
  const cli = cliIn(home);
  try {
    const res = await cli('tools', '--names', 'extra');
    assert.notEqual(res.status, 0);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /Usage: tools \[--names\]/);
    assert.match(formatCommandHelp('tools') ?? '', /--names/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
