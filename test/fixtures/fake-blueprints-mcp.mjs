// @ts-check
// A stand-in 🏗️ Blueprints MCP server over stdio for the F-159-T07 join test: `bom_check` answers the contract file
// Blueprints pins (blueprints-bom-check-answer.json, a byte copy of Blueprints' test/fixtures/bom-check-answer.json);
// with --complete it answers that nothing is missing (`inbox: null`). F-159-T06: it also lists Blueprints' other read
// tools, blueprint_lookup and part_file (blueprints:F-002-T01), and an `upload` with no annotations, as a write tool
// Blueprints might offer one day would be listed. Invented data only.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const answer = JSON.parse(readFileSync(new URL('blueprints-bom-check-answer.json', import.meta.url), 'utf8'));
const out = process.argv.includes('--complete') ? { ...answer, missing: [], inbox: null } : answer;
const target = { type: 'object', properties: { blueprint: { type: 'string' } }, required: ['blueprint'] };
const tools = [
  { name: 'blueprint_lookup', description: 'A blueprint version: its printed parts and bought parts.', inputSchema: target },
  { name: 'bom_check', description: 'What a version still lacks.', inputSchema: target },
  { name: 'part_file', description: "A printed part's files.", inputSchema: target },
  { name: 'upload', description: 'Adds a file to a part.', inputSchema: target },
];
const lookup = { blueprint: 'toy-glider', version: '1.10', printed: [{ id: 'tail-fin', count: 1, material: 'PLA' }], bought: [] };
const answers = { bom_check: out, blueprint_lookup: lookup, part_file: { part: 'tail-fin', files: [] }, upload: { uploaded: true } };
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'blueprints', version: '0' } } });
  if (m.method === 'tools/list') return send({ jsonrpc: '2.0', id: m.id, result: { tools } });
  if (m.method === 'tools/call') {
    const answer = answers[m.params?.name] ?? out;
    return send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(answer) }], structuredContent: answer } });
  }
  send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Unknown method' } });
});
