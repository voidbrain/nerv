import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readConfig, saveTools } from '../src/config.ts';
import { fingerprint as toolFingerprint, type McpTool } from '../src/mcp.ts';
import { makeServer } from '../src/server.ts';
import { Store } from '../src/store.ts';
import {
  formatChangedGrantError,
  formatRegrantLines,
  parseServerTool,
  regrantChangedTools,
} from '../src/tools-regrant.ts';

describe('tools regrant and dot-form parsing', () => {
  it('parses both slash and dot forms and rejects malformed targets', () => {
    assert.deepEqual(parseServerTool('coordinator/search'), { server: 'coordinator', tool: 'search' });
    assert.deepEqual(parseServerTool('coordinator.search'), { server: 'coordinator', tool: 'search' });
    assert.equal(parseServerTool('coordinator'), null);
    assert.equal(parseServerTool('/search'), null);
    assert.equal(parseServerTool('coordinator/'), null);
    assert.equal(parseServerTool('coordinator/a/b'), null);
    assert.equal(parseServerTool(undefined), null);
  });

  it('formats changed-description errors with the exact pasteable command', () => {
    const err = formatChangedGrantError('coordinator', 'search', 'read', '00');
    assert.match(err, /coordinator\.search description changed since it was granted/);
    assert.match(err, /nerv tools grant coordinator\/search --effect read --eva 00/);
    assert.match(err, /nerv tools regrant/);
  });

  it('regrants only tools whose description changed, keeping effect and EVA', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-regrant-'));
    try {
      const oldSearch: McpTool = { name: 'search', description: 'Old search description' };
      const newSearch: McpTool = { name: 'search', description: 'Updated search description' };
      const unchanged: McpTool = { name: 'work_graph', description: 'Same graph description' };
      const offTool: McpTool = { name: 'ping', description: 'Old ping' };

      saveTools(home, {
        mcp: [
          { id: 'coordinator', url: 'http://127.0.0.1:7380/mcp' },
          { id: 'muted', url: 'http://127.0.0.1:7381/mcp', off: true },
        ],
        grants: [
          {
            server: 'coordinator',
            tool: 'search',
            effect: 'read',
            eva: '00',
            fingerprint: toolFingerprint(oldSearch),
          },
          {
            server: 'coordinator',
            tool: 'work_graph',
            effect: 'read',
            eva: '00',
            fingerprint: toolFingerprint(unchanged),
          },
          {
            server: 'muted',
            tool: 'ping',
            effect: 'read',
            eva: '00',
            fingerprint: toolFingerprint(offTool),
          },
        ],
      });

      const res = await regrantChangedTools({
        home,
        listTools: async (srv) => {
          assert.equal(srv.id, 'coordinator', 'off server must not be listed');
          return [newSearch, unchanged];
        },
      });
      assert.deepEqual(res.regranted, [{ server: 'coordinator', tool: 'search', effect: 'read', eva: '00' }]);
      assert.deepEqual(res.refused, []);
      assert.deepEqual(res.missing, []);
      assert.deepEqual(res.errors, []);
      assert.deepEqual(formatRegrantLines(res), ['coordinator/search regranted (read · EVA-00).']);

      const saved = readConfig(home).tools!.grants;
      assert.equal(saved.find((g) => g.tool === 'search')?.fingerprint, toolFingerprint(newSearch));
      assert.equal(saved.find((g) => g.tool === 'work_graph')?.fingerprint, toolFingerprint(unchanged));

      // A second run finds nothing changed
      const again = await regrantChangedTools({ home, listTools: async () => [newSearch, unchanged] });
      assert.deepEqual(again.regranted, []);
      assert.deepEqual(formatRegrantLines(again), ['No tool grants need regranting.']);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('serves POST /api/tools/regrant through the authenticated server', async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-regrant-http-'));
    const store = new Store(':memory:', undefined, { home });
    let called = 0;
    Object.assign(store, {
      regrantTools: async () => {
        called++;
        return {
          regranted: [{ server: 'coordinator', tool: 'search', effect: 'read' as const, eva: '00' as const }],
          refused: [],
          missing: [],
          errors: [],
        };
      },
    });
    const token = 'r'.repeat(32);
    const server = makeServer(store, token, { language: 'en', timeZone: 'Europe/Rome' });
    await new Promise((done) => server.listen(0, '127.0.0.1', () => done(undefined)));
    const port = (server.address() as import('node:net').AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/tools/regrant`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { regranted: { tool: string }[] };
      assert.equal(called, 1);
      assert.equal(body.regranted[0]?.tool, 'search');
    } finally {
      await new Promise((done) => {
        server.close(() => done(undefined));
        server.closeAllConnections();
      });
      store.close();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
