// F-159-T06: 🏗️ Blueprints is one more MCP module. `nerv tools add blueprints …` registers its stdio server, its read
// tools (blueprint_lookup, bom_check, part_file; blueprints:F-002-T01/T02) are granted as reads and offered to the
// planner, a write tool (upload, unlink) is never granted as a read even when the server does not annotate it, and
// `nerv modules` lists it with on/off, reachable and its tool count. Its result is outside text (an MCP server's),
// so the sortie that reads it is tainted. Invented data only; a stand-in server, no real path or address.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { grantRefusal } from '../src/mcp.ts';

const FAKE = fileURLToPath(new URL('fixtures/fake-blueprints-mcp.mjs', import.meta.url));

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

test('F-159-T06: only Blueprints read tools are granted as reads; its write tools never are', () => {
  const tool = (name: string) => ({ name, description: 'x', inputSchema: {} });
  for (const name of ['blueprint_lookup', 'bom_check', 'part_file'])
    assert.equal(grantRefusal(tool(name), 'read', '00', false, 'blueprints'), undefined, name);
  for (const name of ['upload', 'unlink', 'purge'])
    assert.match(
      grantRefusal(tool(name), 'read', '00', false, 'blueprints') ?? '',
      /not one of Blueprints' read tools/,
    );
  // As a change it may be granted (the gate and the owner's card decide each call), and another server is unaffected.
  assert.equal(grantRefusal(tool('upload'), 'write-local', '01', false, 'blueprints'), undefined);
  assert.equal(grantRefusal(tool('upload'), 'read', '00', false, 'notes'), undefined);
});

test(
  'F-159-T06: nerv tools add registers Blueprints, its reads are granted, nerv modules lists it; unreachable is reported',
  { timeout: 60000 },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-blueprints-'));
    const cli = cliIn(home);
    try {
      assert.equal((await cli('init')).status, 0);
      const add = await cli('tools', 'add', 'blueprints', process.execPath, FAKE);
      assert.equal(add.status, 0, add.stderr);
      for (const t of ['blueprint_lookup', 'bom_check', 'part_file']) {
        const g = await cli('tools', 'grant', `blueprints/${t}`);
        assert.equal(g.status, 0, g.stderr);
        assert.match(g.stdout, /granted as a read \(Pattern Green\), EVA-00/);
      }
      const upload = await cli('tools', 'grant', 'blueprints/upload');
      assert.notEqual(upload.status, 0);
      assert.match(upload.stderr, /blueprints\.upload not granted: .*not one of Blueprints' read tools/);
      const listed = await cli('modules');
      assert.equal(listed.status, 0, listed.stderr);
      assert.match(listed.stdout, /Blueprints \(blueprints\) · on · reachable · 3 tool\(s\)/);
      assert.equal((await cli('modules', 'off', 'blueprints')).status, 0);
      assert.match(
        (await cli('modules')).stdout,
        /Blueprints \(blueprints\) · off · not asked while off · 3 tool\(s\)/,
      );
      assert.equal((await cli('modules', 'on', 'blueprints')).status, 0);
      // The server cannot start: the module says so, its grants stay.
      const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as {
        tools: { mcp: { id: string; command: string; args: string[] }[] };
      };
      config.tools.mcp[0]!.command = 'nerv-no-such-blueprints-server';
      config.tools.mcp[0]!.args = [];
      writeFileSync(join(home, 'config.json'), JSON.stringify(config));
      assert.match(
        (await cli('modules')).stdout,
        /Blueprints \(blueprints\) · on · not reachable: .*nerv-no-such-blueprints-server not found.* · 3 tool\(s\)/,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

// Review of #1761: the guard follows the server, not the id it is registered under. A stdio server that names itself
// blueprints (its initialize answer's serverInfo.name) gets the same refusal under any id.
test(
  'F-159-T06 review: Blueprints registered under another id still has only its read tools granted as reads',
  {
    timeout: 60000,
  },
  async () => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-blueprints-id-'));
    const cli = cliIn(home);
    try {
      assert.equal((await cli('init')).status, 0);
      assert.equal((await cli('tools', 'add', 'plans', process.execPath, FAKE)).status, 0);
      const upload = await cli('tools', 'grant', 'plans/upload');
      assert.notEqual(upload.status, 0, upload.stdout);
      assert.match(upload.stderr, /plans\.upload not granted: .*not one of Blueprints' read tools/);
      const read = await cli('tools', 'grant', 'plans/bom_check');
      assert.equal(read.status, 0, read.stderr);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

/** A fake local model: Misato follows its script; every system prompt (the tools she is offered) is kept. */
async function model(script: string[]) {
  const systems: string[] = [];
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (d) => (raw += d))
      .on('end', () => {
        const sys = (JSON.parse(raw) as { messages: { content: string }[] }).messages[0]!.content;
        let out = '{"reply":"ok"}';
        if (sys.startsWith('You are Casper')) out = '{"vote":"approve","reason":"Matches.","confidence":0.9}';
        else if (!sys.startsWith('You are a consultant')) {
          systems.push(sys);
          out = script.shift() ?? '{"reply":"done"}';
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ choices: [{ message: { content: out }, finish_reason: 'stop' }] }));
      });
  });
  await new Promise<void>((d) => s.listen(0, '127.0.0.1', d));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`,
    systems,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}

test(
  'F-159-T06: through every process, the planner is offered the granted Blueprints reads, a call answers and taints the sortie',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-blueprints-run-'));
    const cli = cliIn(home);
    const m = await model([
      '{"action":{"tool":"blueprints.blueprint_lookup","args":{"blueprint":"toy-glider"}}}',
      '{"reply":"The toy glider has one printed tail fin."}',
    ]);
    let r: InstanceType<typeof Runtime> | undefined;
    try {
      assert.equal((await cli('init')).status, 0);
      assert.equal((await cli('tools', 'add', 'blueprints', process.execPath, FAKE)).status, 0);
      for (const t of ['blueprint_lookup', 'part_file'])
        assert.equal((await cli('tools', 'grant', `blueprints/${t}`)).status, 0);
      const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
      config.models = {
        local: { baseUrl: m.url, model: 'm' },
        roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
      };
      writeFileSync(join(home, 'config.json'), JSON.stringify(config));
      r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      const one = await r.chat('What does the toy glider need printed?', 'cli');
      assert.match(m.systems[0]!, /blueprints\.blueprint_lookup/, 'a granted read is offered');
      assert.match(m.systems[0]!, /blueprints\.part_file/);
      assert.doesNotMatch(m.systems[0]!, /blueprints\.bom_check|blueprints\.upload/, 'an ungranted tool is not');
      assert.deepEqual(
        one.steps.map((s) => [s.tool, s.outcome]),
        [['blueprints.blueprint_lookup', 'grant']],
      );
      assert.match(JSON.stringify(one.steps[0]!.result), /tail-fin/);
      // Its result is outside text: the sortie that read it is tainted, as for every MCP tool (F-027).
      assert.equal(one.steps[0]?.tainted, true);
      assert.equal((await r.sortie(one.sortieId))?.trust, 'tainted');
    } finally {
      await r?.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
