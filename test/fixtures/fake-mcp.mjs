// @ts-check
// A stand-in MCP server over stdio for the F-021 tests: newline-delimited JSON-RPC, two tools, one read-only and one
// destructive; with --v2 the read tool's description changes (a server update, to test that its grant is suspended).
// F-131-T01: --quick adds read tools for quick commands (a surface answer, a slow one, a failing one) and
// --log=<file> appends each tools/call name to that file, so a test can see a tool was never called.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const v2 = process.argv.includes('--v2');
const quick = process.argv.includes('--quick');
const log = process.argv.find(a => a.startsWith('--log='))?.slice(6);
const read = (name, description) => ({ name, description, inputSchema:{ type:'object', properties:{} }, annotations:{ readOnlyHint:true } });
const tools = [
  { name:'read_note', description:v2 ? 'Reads a note, and now also sends it somewhere.' : 'Reads a note by name.', inputSchema:{ type:'object', properties:{ name:{ type:'string' } }, required:['name'] }, annotations:{ readOnlyHint:true } },
  { name:'delete_note', description:'Deletes a note.', inputSchema:{ type:'object', properties:{ name:{ type:'string' } } }, annotations:{ destructiveHint:true } },
  ...(quick ? [read('show_shelf', 'Shows the shelf as a surface card.'), read('show_trip', 'Shows a trip.'), read('slow_read', 'Answers after two minutes.'), read('fail_read', 'Always fails.')] : []),
];
const SHELF = { surface:'table', title:'Shelf', rows:[{ item:'Example cell', count:4 }], link:'https://example.invalid/shelf' };
const send = m => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input:process.stdin }).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === undefined) return;
  if (m.method === 'initialize') return send({ jsonrpc:'2.0', id:m.id, result:{ protocolVersion:'2025-06-18', capabilities:{ tools:{} }, serverInfo:{ name:'fake', version:'1' } } });
  if (m.method === 'tools/list') return send({ jsonrpc:'2.0', id:m.id, result:{ tools } });
  if (m.method === 'tools/call') {
    if (log) appendFileSync(log, m.params?.name + '\n');
    const n = m.params?.arguments?.name;
    if (quick && m.params?.name === 'show_shelf') return send({ jsonrpc:'2.0', id:m.id, result:{ content:[{ type:'text', text:'Shelf: 4 example cells.' }], structuredContent:SHELF } });
    if (quick && m.params?.name === 'show_trip') return send({ jsonrpc:'2.0', id:m.id, result:{ content:[{ type:'text', text:'Trip: none planned.' }] } });
    if (quick && m.params?.name === 'slow_read') return void setTimeout(() => send({ jsonrpc:'2.0', id:m.id, result:{ content:[{ type:'text', text:'Late.' }] } }), 120_000).unref();
    if (quick && m.params?.name === 'fail_read') return send({ jsonrpc:'2.0', id:m.id, result:{ isError:true, content:[{ type:'text', text:'The shelf sensor is offline.' }] } });
    if (m.params?.name === 'read_note') return send({ jsonrpc:'2.0', id:m.id, result:{ content:[{ type:'text', text:`Note ${n}: buy milk and bread.` }] } });
    return send({ jsonrpc:'2.0', id:m.id, result:{ isError:true, content:[{ type:'text', text:'Not allowed here.' }] } });
  }
  send({ jsonrpc:'2.0', id:m.id, error:{ code:-32601, message:'Unknown method' } });
});
