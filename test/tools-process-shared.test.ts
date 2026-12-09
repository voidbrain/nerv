// B-285: the tools process keeps one connection per MCP server and the Workshop and Summary cards read several tools
// at once. A read that fails must fail only itself: the other reads holding the same connection get their own answer,
// not 'MCP server is not connected.' A stand-in index over streamable HTTP; neutral invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fingerprint } from '../src/mcp.ts';
import { ProcessClient } from '../src/process-client.ts';

const TOOL = {
  name: 'waiting_on_me',
  description: 'Steps waiting on the owner.',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
};

test('B-285: one read failing does not close the connection under another read in flight', async () => {
  // The failing call is held until the second read lists the tools; then it fails (HTTP 500) before the second
  // read's own call is sent, as when the index times out one read while it rebuilds.
  let held: ServerResponse | undefined;
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => done(raw));
    });
  const s: Server = createServer((req, res) => {
    void (async () => {
      const m = JSON.parse(await body(req)) as {
        id?: number;
        method: string;
        params?: { arguments?: { fail?: boolean } };
      };
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const answer = (result: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      };
      if (m.method === 'initialize')
        return answer({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'index' } });
      if (m.method === 'tools/list') {
        if (held) {
          held.statusCode = 500;
          held.end('busy');
          held = undefined;
          await new Promise((d) => setTimeout(d, 200));
        }
        return answer({ tools: [TOOL] });
      }
      if (m.params?.arguments?.fail) {
        held = res;
        return;
      }
      answer({ content: [{ type: 'text', text: 'Nothing waits on you.' }] });
    })();
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  const url = `http://127.0.0.1:${(s.address() as { port: number }).port}/mcp`;
  const home = mkdtempSync(join(tmpdir(), 'nerv-tools-shared-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ tools: { mcp: [{ id: 'index', url }], grants: [] } }));
  const tools = new ProcessClient(new URL('../src/tools-process.ts', import.meta.url), [home], 'tools', 30_000);
  const read = (args: Record<string, unknown>) =>
    tools.call('tools.call', { server: 'index', tool: TOOL.name, args, fingerprint: fingerprint(TOOL) }) as Promise<{
      text?: string;
      error?: string;
    }>;
  try {
    const failing = read({ fail: true });
    while (!held) await new Promise((d) => setTimeout(d, 10));
    const other = read({});
    assert.match((await failing).error ?? '', /HTTP 500/);
    assert.deepEqual(await other, { text: 'Nothing waits on you.' });
    // The failed connection is not reused: the next read opens a new one and answers.
    assert.deepEqual(await read({}), { text: 'Nothing waits on you.' });
  } finally {
    tools.close();
    await new Promise<void>((d) => {
      s.close(() => d());
      s.closeAllConnections();
    });
    rmSync(home, { recursive: true, force: true });
  }
});
