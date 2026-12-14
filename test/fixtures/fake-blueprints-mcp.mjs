// @ts-check
// A stand-in 🏗️ Blueprints MCP server over stdio for the F-159-T07 join test: `bom_check` answers the contract file
// Blueprints pins (blueprints-bom-check-answer.json, a byte copy of Blueprints' test/fixtures/bom-check-answer.json);
// with --complete it answers that nothing is missing (`inbox: null`). Invented data only.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const answer = JSON.parse(readFileSync(new URL('blueprints-bom-check-answer.json', import.meta.url), 'utf8'));
const out = process.argv.includes('--complete') ? { ...answer, missing: [], inbox: null } : answer;
const tools = [{ name: 'bom_check', description: 'What a version still lacks.', inputSchema: { type: 'object', properties: { blueprint: { type: 'string' } }, required: ['blueprint'] }, annotations: { readOnlyHint: true } }];
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'blueprints', version: '0' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools } });
  if (m.method === 'tools/call') return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out } });
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown method' } });
});
