import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpClient, fingerprint, grantRefusal, validateTools, type McpStdioServer } from '../src/mcp.ts';
import { builtinToolDescriptors, builtinTools, toolDocs } from '../src/executors.ts';
const FAKE = fileURLToPath(new URL('./fixtures/fake-mcp.mjs', import.meta.url));
const server = (id = 'notes', v2 = false): McpStdioServer => ({
  id,
  command: process.execPath,
  args: [FAKE, ...(v2 ? ['--v2'] : [])],
});
test("NERV's own tools expose stable versioned descriptors in the tool registry (F-021)", () => {
  assert.equal(builtinToolDescriptors.length, builtinTools.length);
  // B-341: Misato gets her tools grouped by subject, so Land and Add to train (F-191-T07) have planner docs too
  // F-223-T03: lane.approve is not either: only `nerv lane propose` makes its card.
  // F-185-T04: queue.start_batch is not in them either: only the service's queue supervisor proposes it; nor is
  // F-268-T03's queue.set and F-268-T07's queue.go_on: only the owner's own press makes them. B-443-T02: the episode tools wait for room in them (B-443-T03).
  // F-228-T05: only a coding job's package request makes the coding.install_package card.
  // F-087-T11: NERV runs printer.status itself for the owner's question; her docs have no room (B-420-T02).
  // F-087-T16: only the owner's own words start printer.pause and printer.resume.
  assert.equal(
    builtinToolDescriptors.length,
    toolDocs.length + 12,
    'printer.status, printer.pause, printer.resume, kaji.run, lane.approve, queue.start_batch, queue.set, queue.go_on, policy.lower_sync (F-110-T08), memory.forget_episode, memory.restore_episode and coding.install_package are not in the planner docs',
  );
  assert.ok(builtinToolDescriptors.every((tool) => tool.source === 'nerv'));
  assert.ok(builtinToolDescriptors.every((tool) => /^[0-9a-f]{16}$/.test(tool.version)));
  assert.equal(new Set(builtinToolDescriptors.map((tool) => tool.name)).size, builtinToolDescriptors.length);
  assert.equal(builtinToolDescriptors.find((tool) => tool.name === 'reminders.add')?.effect, 'write-local');
});
test('the tools config: reserved server ids refused, grants only for known servers, a known effect class (F-021, F-123)', () => {
  assert.throws(() => validateTools({ mcp: [{ id: 'reminders', command: 'x' }] }), /not one of NERV's own/);
  assert.throws(
    () =>
      validateTools({
        mcp: [],
        grants: [{ server: 'nope', tool: 't', effect: 'read', eva: '00', fingerprint: '0123456789abcdef' }],
      }),
    /unknown server/,
  );
  assert.throws(
    () =>
      validateTools({
        mcp: [{ id: 'notes', command: 'x' }],
        grants: [{ server: 'notes', tool: 't', effect: 'everything', eva: '00', fingerprint: '0123456789abcdef' }],
      }),
    /effect is one of/,
  );
  assert.deepEqual(
    validateTools({
      mcp: [{ id: 'notes', command: 'x' }],
      grants: [{ server: 'notes', tool: 't', effect: 'read', eva: '00', fingerprint: '0123456789abcdef' }],
    }).grants.length,
    1,
  );
  // B-175 stage 2: the opt-in to tainted conversations exists only on a read grant, and only as true.
  const optIn = (effect: string, allowTainted: unknown) =>
    validateTools({
      mcp: [{ id: 'notes', command: 'x' }],
      grants: [{ server: 'notes', tool: 't', effect, eva: '00', fingerprint: '0123456789abcdef', allowTainted }],
    });
  assert.equal(optIn('read', true).grants[0]!.allowTainted, true);
  for (const effect of ['write-local', 'write-external', 'irreversible'])
    assert.throws(() => optIn(effect, true), /allowTainted is only for a read grant/);
  // Owner decision 2026-11-27: a url server on the owner's tailnet (a .ts.net name) may opt in too; a public one never.
  const urlOptIn = (url: string) =>
    validateTools({
      mcp: [{ id: 'hub', url }],
      grants: [
        { server: 'hub', tool: 't', effect: 'read', eva: '00', fingerprint: '0123456789abcdef', allowTainted: true },
      ],
    });
  assert.equal(urlOptIn('https://raspberrypi.tail1234.ts.net/mcp').grants[0]!.allowTainted, true);
  for (const url of [
    'https://hub.example.test/mcp',
    'https://ts.net/mcp',
    'https://hub.ts.net.example.test/mcp',
    'https://hubts.net/mcp',
    'https://.ts.net/mcp',
    'https://hub.tailx.ts.net./mcp',
  ])
    assert.throws(() => urlOptIn(url), /only for a command server or a url server on your tailnet/, url);
  // A tailnet name as user info is refused before the grant check (the host is evil.example.test).
  assert.throws(() => urlOptIn('https://hub.tailx.ts.net@evil.example.test/mcp'), /no user name or password/);
  assert.throws(() => optIn('read', 'yes'), /allowTainted is true or absent/);
  assert.throws(() => optIn('read', false), /allowTainted is true or absent/);
  assert.match(
    grantRefusal({ name: 'd', annotations: { destructiveHint: true } }, 'read', '00')!,
    /cannot be granted as a read/,
  );
  // F-123: a write is granted with its effect class, and the gate then decides (writes were refused before).
  assert.equal(grantRefusal({ name: 'r' }, 'write-local', '01'), undefined);
  assert.match(grantRefusal({ name: 'r' }, 'everything', '01')!, /effect is one of/);
  assert.equal(grantRefusal({ name: 'r', annotations: { readOnlyHint: true } }, 'read', '00'), undefined);
});
test('an MCP server over stdio: tools listed, a call answered, the fingerprint follows the description (F-021)', async () => {
  assert.equal(
    fingerprint({
      name: 'read_note',
      description: 'Reads one note.',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true },
    }),
    '63a67c8c6510dd5f',
    'existing grants keep their descriptor fingerprint across the unified registry change',
  );
  const c = new McpClient(server());
  const c2 = new McpClient(server('notes', true));
  try {
    const tools = await c.listTools();
    assert.deepEqual(
      tools.map((t) => t.name),
      ['read_note', 'delete_note'],
    );
    assert.deepEqual(await c.callTool('read_note', { name: 'shopping' }), {
      text: 'Note shopping: buy milk and bread.',
      isError: false,
    });
    assert.deepEqual(await c.callTool('delete_note', { name: 'x' }), { text: 'Not allowed here.', isError: true });
    const v1 = fingerprint(tools[0]!),
      v2 = fingerprint((await c2.listTools())[0]!);
    assert.match(v1, /^[0-9a-f]{16}$/);
    assert.notEqual(v1, v2, 'a changed description is a new fingerprint');
    assert.equal(fingerprint(tools[0]!), v1, 'stable');
  } finally {
    c.close();
    c2.close();
  }
});
/** B-148: run `make` with PATH set to a folder that holds no node, as under launchd (PATH=/usr/bin:/bin:...). */
function withoutNodeOnPath<T>(make: (empty: string) => T): T {
  const saved = process.env.PATH;
  const empty = mkdtempSync(join(tmpdir(), 'nerv-path-'));
  process.env.PATH = empty;
  try {
    return make(empty);
  } finally {
    process.env.PATH = saved;
  }
}
test('B-148: an MCP server configured with a bare node starts when PATH lacks the node folder', async () => {
  let folder = '';
  const c = withoutNodeOnPath((empty) => {
    folder = empty;
    return new McpClient({ id: 'notes', command: 'node', args: [FAKE] });
  });
  try {
    assert.deepEqual(
      (await c.listTools()).map((t) => t.name),
      ['read_note', 'delete_note'],
    );
  } finally {
    c.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
test('B-148: a bare command found nowhere names the command and the folders searched', async () => {
  let searched = '';
  const c = withoutNodeOnPath((empty) => {
    searched = empty;
    return new McpClient({ id: 'notes', command: 'nerv-no-such-mcp-server', args: [] });
  });
  try {
    await assert.rejects(c.listTools(), (e: Error) => {
      assert.match(e.message, /nerv-no-such-mcp-server/);
      assert.match(e.message, /not found/);
      assert.ok(e.message.includes(searched), `names the PATH folder searched: ${e.message}`);
      return true;
    });
  } finally {
    c.close();
    rmSync(searched, { recursive: true, force: true });
  }
});
/** A fake local model: Misato follows its script; every system prompt (the tools Misato is offered) is kept. */
async function model(script: string[]) {
  const systems: string[] = [],
    consulted: string[] = [];
  const s = createServer((req, res) => {
    let raw = '';
    req
      .on('data', (d) => (raw += d))
      .on('end', () => {
        const r = JSON.parse(raw) as { messages: { content: string }[] };
        const sys = r.messages[0]!.content;
        let out = '{"reply":"ok"}';
        if (sys.startsWith('You are Casper')) out = '{"vote":"approve","reason":"Matches.","confidence":0.9}';
        else if (sys.startsWith('You are a consultant')) consulted.push(r.messages.at(-1)!.content);
        else {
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
    consulted,
    close: () =>
      new Promise<void>((d) => {
        s.close(() => d());
        s.closeAllConnections();
      }),
  };
}
test(
  'through every process: a granted read runs through the gate and the tools process; an ungranted, changed or EVA-03 tool never runs (F-021)',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const probe = new McpClient(server());
    const fp = fingerprint((await probe.listTools())[0]!);
    probe.close();
    const script = [
      '{"action":{"tool":"notes.read_note","args":{"name":"shopping"}}}',
      '{"reply":"Your shopping note says milk and bread."}',
      '{"action":{"tool":"notes.delete_note","args":{"name":"shopping"}}}',
      '{"reply":"I cannot delete notes."}',
    ];
    const m = await model(script);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-'));
    const config = (srv: McpStdioServer, eva = '00') =>
      writeFileSync(
        join(home, 'config.json'),
        JSON.stringify({
          models: {
            local: { baseUrl: m.url, model: 'm' },
            roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
          },
          tools: { mcp: [srv], grants: [{ server: 'notes', tool: 'read_note', effect: 'read', eva, fingerprint: fp }] },
        }),
      );
    config(server());
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await r.ready();
      const one = await r.chat('What is on my shopping note?');
      assert.match(m.systems[0]!, /notes\.read_note/, 'the granted tool is offered');
      assert.doesNotMatch(m.systems[0]!, /notes\.delete_note/, 'an ungranted one is not');
      assert.deepEqual(
        one.steps.map((s) => [s.tool, s.outcome]),
        [['notes.read_note', 'grant']],
      );
      assert.deepEqual(one.steps[0]!.result, { text: 'Note shopping: buy milk and bread.' });
      assert.equal(one.reply, 'Your shopping note says milk and bread.');
      const ev = await r.events(one.sortieId);
      assert.ok(
        ev.some((e) => e.kind === 'grant.used'),
        'the single-use grant was used',
      );
      // B-025: granted for EVA-00, it runs under EVA-00, not the EVA its stage alone would pick.
      assert.equal((ev.find((e) => e.kind === 'ballot')!.payload as { executor: string }).executor, 'eva-00');
      // B-024: the consultant is told what Misato can do: NERV's own tools and the granted one.
      const told =
        (JSON.parse(m.consulted[0]!) as { tools?: { name: string; about: string }[] }).tools?.map((t) => t.name) ?? [];
      assert.ok(told.includes('notes.read_note') && told.includes('reminders.add'), told.join(', '));
      assert.ok(!told.includes('notes.delete_note'), 'not an ungranted one');
      assert.deepEqual((ev.find((e) => e.kind === 'action.done')!.payload as { result: unknown }).result, {
        text: 'Note shopping: buy milk and bread.',
      });
      const two = await r.chat('Delete my shopping note');
      assert.deepEqual(
        two.steps.map((s) => [s.tool, s.outcome]),
        [['notes.delete_note', 'invalid']],
        'not granted: back to Misato, never a card',
      );
      // The server changed the tool's description: its grant is suspended, Misato is no longer offered it.
      config(server('notes', true));
      const ext = await r.externalTools(true);
      assert.equal(ext.byName.size, 0);
      assert.deepEqual(
        ext.suspended.map((x) => x.name),
        ['notes.read_note'],
      );
      assert.match(ext.suspended[0]!.why, /changed since it was granted/);
      // Granted for EVA-03: no sandbox yet (F-049), so it does not run.
      config(server(), '03');
      await r.externalTools(true);
      script.push('{"action":{"tool":"notes.read_note","args":{"name":"x"}}}', '{"reply":"not now"}');
      const three = await r.chat('Read note x');
      assert.equal(three.steps[0]?.outcome, 'invalid');
      assert.match(three.steps[0]?.error ?? '', /EVA-03 .*needs a sandbox NERV does not have yet/);
    } finally {
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'B-148: doctor, through the tools process with no node on its PATH, lists each MCP server and why one cannot start',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { local: { baseUrl: 'http://127.0.0.1:9/v1', model: 'm' }, roles: { misato: { route: 'local' } } },
        tools: {
          mcp: [
            { id: 'notes', command: 'node', args: [FAKE] },
            { id: 'broken', command: 'nerv-no-such-mcp-server', args: [] },
          ],
          grants: [],
        },
      }),
    );
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await r.ready();
      type Doc = { mcp: { server: string; tools?: number; error?: string }[]; degraded: string[] };
      let doc: Doc | undefined;
      // The tools process starts with the PATH launchd gives the service: no node folder on it.
      const saved = process.env.PATH;
      const empty = mkdtempSync(join(tmpdir(), 'nerv-path-'));
      process.env.PATH = empty;
      try {
        for (let i = 0; i < 20; i++) {
          doc = (await r.doctor()) as Doc;
          if (!doc.mcp.some((x) => /still starting/.test(x.error ?? ''))) break;
        }
      } finally {
        process.env.PATH = saved;
        rmSync(empty, { recursive: true, force: true });
      }
      assert.deepEqual(doc!.mcp[0], { server: 'notes', tools: 2 });
      assert.equal(doc!.mcp[1]!.server, 'broken');
      assert.match(doc!.mcp[1]!.error ?? '', /could not start: nerv-no-such-mcp-server not found \(searched /);
      assert.ok(
        doc!.degraded.some((d) => d.startsWith('MCP server broken: ')),
        doc!.degraded.join(' | '),
      );
    } finally {
      await r.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'the CLI: tools add, list, a destructive tool refused as a read, grant pinned to the description, revoke (F-021)',
  { timeout: 60000 },
  async () => {
    const { spawnSync } = await import('node:child_process');
    const { readFileSync } = await import('node:fs');
    const home = mkdtempSync(join(tmpdir(), 'nerv-tools-cli-'));
    const run = (...a: string[]) =>
      spawnSync(process.execPath, ['src/cli.ts', ...a], {
        env: { ...process.env, NERV_HOME: home, NERV_PORT: '9' },
        encoding: 'utf8',
      });
    try {
      assert.equal(run('init').status, 0);
      const own = run('tools').stdout;
      assert.match(own, /NERV · \d+ built-in tool\(s\)/);
      assert.match(own, /reminders\.add · write-local · version [0-9a-f]{16}/);
      assert.match(own, /No MCP servers yet/);
      // F-176-T01: built-ins by name, so families (batteries.*, reminders.*) stay together.
      const ownNames = [...own.matchAll(/^ {3}(\S+) · /gm)].map((m) => m[1]!);
      assert.deepEqual(
        ownNames,
        [...ownNames].sort((a, b) => a.localeCompare(b)),
      );
      assert.equal(run('tools', 'add', 'notes', process.execPath, FAKE).status, 0);
      assert.equal(run('tools', 'add', 'alpha', process.execPath, FAKE).status, 0);
      const list = run('tools').stdout;
      assert.match(list, /notes\.read_note · read-only · not granted/);
      // F-176-T01: NERV first, then the servers by name; within a server, tools by name.
      assert.ok(
        list.indexOf('NERV · ') < list.indexOf('alpha · ') && list.indexOf('alpha · ') < list.indexOf('notes · '),
      );
      assert.ok(list.indexOf('notes.delete_note') < list.indexOf('notes.read_note'));
      assert.match(list, /notes\.delete_note · destructive · not granted/);
      const bad = run('tools', 'grant', 'notes/delete_note');
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, /cannot be granted as a read/);
      const ok = run('tools', 'grant', 'notes/read_note');
      assert.equal(ok.status, 0, ok.stderr);
      assert.match(ok.stdout, /granted as a read \(Pattern Green\), EVA-00/);
      assert.match(run('tools').stdout, /notes\.read_note · read-only · granted read · EVA-00/);
      assert.match(readFileSync(join(home, 'config.json'), 'utf8'), /"fingerprint": "[0-9a-f]{16}"/);
      // B-175-T06: the stage 2 opt-in from the CLI; granting again without the flag turns it off.
      const optIn = run('tools', 'grant', 'notes/read_note', '--allow-tainted');
      assert.equal(optIn.status, 0, optIn.stderr);
      assert.match(optIn.stdout, /also runs in a conversation that saw a tool result/);
      assert.doesNotMatch(optIn.stdout, /your own/, "B-585: only nerv tools mine makes a server the owner's own");
      assert.match(readFileSync(join(home, 'config.json'), 'utf8'), /"allowTainted": true/);
      assert.match(
        run('tools').stdout,
        /notes\.read_note · read-only · granted read · EVA-00 · runs after tool results/,
      );
      assert.equal(run('tools', 'grant', 'notes/read_note').status, 0);
      assert.doesNotMatch(readFileSync(join(home, 'config.json'), 'utf8'), /allowTainted/);
      assert.match(run('tools').stdout, /notes\.read_note · read-only · granted read · EVA-00\n/);
      const change = run('tools', 'grant', 'notes/delete_note', '--effect', 'irreversible', '--allow-tainted');
      assert.notEqual(change.status, 0);
      assert.match(change.stderr, /allowTainted is only for a read grant/);
      assert.equal(run('tools', 'revoke', 'notes/read_note').status, 0);
      assert.match(run('tools').stdout, /notes\.read_note · read-only · not granted/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test('a server that fails at start says why: the last lines of its error output (B-019)', async () => {
  const { writeFileSync, mkdtempSync, rmSync } = await import('node:fs');
  const dir = mkdtempSync(join(tmpdir(), 'nerv-mcp-bad-'));
  const bad = join(dir, 'bad.mjs');
  writeFileSync(bad, "console.error('Error: Cannot find module \\'./npm-cli.js\\'');process.exit(1);");
  const c = new McpClient({ id: 'bad', command: process.execPath, args: [bad] });
  try {
    await assert.rejects(c.listTools(), /MCP server ended \(exit 1\): Error: Cannot find module '\.\/npm-cli\.js'/);
  } finally {
    c.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("B-025: a granted tool runs under the stricter of its grant's EVA and the stage's; EVA-03 stays quarantine", async () => {
  const { stricter } = await import('../src/policy.ts');
  assert.equal(stricter('eva-02', 'eva-00'), 'eva-00', 'granted for EVA-00 in production: EVA-00');
  assert.equal(stricter('eva-00', 'eva-02'), 'eva-00', 'a prototype stage still confines a tool granted for EVA-02');
  assert.equal(stricter('eva-01', 'eva-02'), 'eva-01');
  assert.equal(stricter('eva-03', 'eva-00'), 'eva-03', 'tainted local work stays in quarantine');
  assert.equal(stricter('eva-02', undefined), 'eva-02', "NERV's own tools: the stage decides");
});

test(
  'B-175: a read refused for isolation after an earlier read in the same request: the reply answers from the earlier result and says what could not be read',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const probe = new McpClient(server());
    const fp = fingerprint((await probe.listTools())[0]!);
    probe.close();
    const first = '{"action":{"tool":"notes.read_note","args":{"name":"first"}}}';
    const m = await model([
      // Owner evidence 2026-11-26: the first read ran, the second was refused, the reply ignored the first result.
      first,
      '{"action":{"tool":"notes.read_note","args":{"name":"second"}}}',
      '{"reply":"Your first note says milk and bread."}',
      // Again, and this time Misato insists on the refused read: the service answers from the result itself.
      '{"action":{"tool":"notes.read_note","args":{"name":"third"}}}',
      '{"action":{"tool":"notes.read_note","args":{"name":"fourth"}}}',
      '{"action":{"tool":"notes.read_note","args":{"name":"fourth"}}}',
      // A script on the extra turn runs nothing either.
      '{"action":{"tool":"notes.read_note","args":{"name":"fifth"}}}',
      '{"action":{"tool":"notes.read_note","args":{"name":"sixth"}}}',
      '{"script":{"steps":[{"tool":"reminders.list","args":{}}]}}',
    ]);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-same-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: m.url, model: 'm' },
          roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
        },
        tools: {
          mcp: [server()],
          grants: [{ server: 'notes', tool: 'read_note', effect: 'read', eva: '00', fingerprint: fp }],
        },
      }),
    );
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await r.ready();
      const one = await r.chat('Read my notes', 'cli');
      assert.deepEqual(
        one.steps.filter((s) => s.tool).map((s) => s.outcome),
        ['grant', 'reject'],
      );
      assert.match(one.reply ?? '', /^Your first note says milk and bread\./);
      assert.match(one.reply ?? '', /notes\.read_note/);
      assert.match(one.reply ?? '', /this same request/);
      const two = await r.chat('Read my other notes', 'dashboard');
      assert.deepEqual(
        two.steps.filter((s) => s.tool).map((s) => s.outcome),
        ['grant', 'reject'],
        'the second refused read is never sent to the gate again',
      );
      assert.match(two.reply ?? '', /Note third: buy milk and bread\./);
      assert.match(two.reply ?? '', /this same request/);
      const three = await r.chat('Read my last notes', 'telegram:1');
      assert.deepEqual(
        three.steps.filter((s) => s.tool).map((s) => s.outcome),
        ['grant', 'reject'],
        'no script step runs after the refusal',
      );
      assert.match(three.reply ?? '', /Note fifth: buy milk and bread\./);
    } finally {
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'B-175 stage 2: through every process, an opted-in read grant runs again in a tainted conversation',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const probe = new McpClient(server());
    const fp = fingerprint((await probe.listTools())[0]!);
    probe.close();
    const m = await model([
      '{"action":{"tool":"notes.read_note","args":{"name":"first"}}}',
      '{"reply":"First read."}',
      '{"action":{"tool":"notes.read_note","args":{"name":"second"}}}',
      '{"reply":"Second read."}',
    ]);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-optin-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: m.url, model: 'm' },
          roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
        },
        tools: {
          mcp: [server()],
          grants: [
            { server: 'notes', tool: 'read_note', effect: 'read', eva: '00', fingerprint: fp, allowTainted: true },
          ],
        },
      }),
    );
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await r.ready();
      const first = await r.chat('Read my first note', 'cli');
      assert.equal(first.steps[0]?.outcome, 'grant');
      const next = await r.chat('Now read my second note', 'cli');
      assert.equal((await r.sortie(next.sortieId))?.trust, 'tainted', 'the conversation is still tainted');
      assert.equal(next.steps[0]?.outcome, 'grant');
      assert.deepEqual(next.steps[0]?.result, { text: 'Note second: buy milk and bread.' });
      assert.equal(next.reply, 'Second read.');
      const ballots = (await r.events(next.sortieId)).filter((e) => e.kind === 'ballot');
      assert.equal((ballots[0]!.payload as { executor: string }).executor, 'eva-00');
    } finally {
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  "B-585: through every process, a reminder after an MCP read asks until the owner's mark holds for that server's address",
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const { markOwnServer, OWN_SERVERS_FILE } = await import('../src/own-servers.ts');
    const probe = new McpClient(server());
    const fp = fingerprint((await probe.listTools())[0]!);
    probe.close();
    const read = '{"action":{"tool":"notes.read_note","args":{"name":"first"}}}';
    const remind = (day: number) =>
      `{"action":{"tool":"reminders.add","args":{"title":"Water the basil","due":"2099-01-${day}T09:00:00Z"}}}`;
    const m = await model([read, remind(15), read, remind(16), '{"reply":"Done."}', read, remind(17)]);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-mine-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: m.url, model: 'm' },
          roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
        },
        tools: {
          mcp: [server()],
          grants: [{ server: 'notes', tool: 'read_note', effect: 'read', eva: '00', fingerprint: fp }],
        },
      }),
    );
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const last = async (channel: string) =>
      (await r.chat('Read my note, then remind me to water the basil', channel)).steps
        .filter((s) => s.tool)
        .map((s) => s.outcome);
    try {
      await r.ready();
      assert.deepEqual(await last('cli'), ['grant', 'approval'], 'not marked');
      await markOwnServer(home, 'notes', { interactive: true, ask: async () => 'notes' });
      assert.deepEqual(await last('dashboard'), ['grant', 'grant'], 'marked, without a restart');
      writeFileSync(join(home, OWN_SERVERS_FILE), JSON.stringify({ notes: 'https://other.example.ts.net/mcp' }));
      assert.deepEqual(await last('telegram'), ['grant', 'approval'], 'marked at another address');
    } finally {
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'B-175-T04: a dashboard follow-up within 30 minutes carries the earlier exchange, so its taint, into the next sortie',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const probe = new McpClient(server());
    const fp = fingerprint((await probe.listTools())[0]!);
    probe.close();
    // Owner check 2026-11-27 (S-DFCA, then S-6AAF on NERV-01): the follow-up opened trusted with no context.intake.
    const m = await model([
      '{"action":{"tool":"notes.read_note","args":{"name":"strains"}}}',
      '{"action":{"tool":"notes.read_note","args":{"name":"plants"}}}',
      '{"reply":"Your strains: one."}',
      '{"action":{"tool":"notes.read_note","args":{"name":"plants"}}}',
    ]);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-followup-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: m.url, model: 'm' },
          roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
        },
        tools: {
          mcp: [server()],
          grants: [{ server: 'notes', tool: 'read_note', effect: 'read', eva: '00', fingerprint: fp }],
        },
      }),
    );
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await r.ready();
      const one = await r.chat('quali genetiche ho?', 'dashboard');
      assert.equal((await r.sortie(one.sortieId))?.trust, 'tainted');
      const two = await r.chat('e quali piante sto coltivando?', 'dashboard');
      const intake = (await r.events(two.sortieId)).filter((e) => e.kind === 'context.intake');
      assert.deepEqual(
        intake.map((e) => (e.payload as { source: string; trust: string }).trust),
        ['tainted'],
        'the earlier exchange is context of the follow-up',
      );
      assert.equal((await r.sortie(two.sortieId))?.trust, 'tainted');
      assert.deepEqual(
        two.steps.filter((s) => s.tool).map((s) => s.outcome),
        ['reject'],
      );
    } finally {
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'B-175-T09: a failed misato.context read is recorded and surfaced instead of passing for an empty conversation',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const m = await model(['{"reply":"First empty reply."}', '{"reply":"Fallback reply without context."}']);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-ctx-err-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: m.url, model: 'm' },
          roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
        },
      }),
    );
    const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    const logged: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    };
    try {
      await r.ready();
      // An empty conversation succeeds with no error event and no error log.
      const empty = await r.chat('Hello with no earlier exchange', 'dashboard');
      assert.equal(empty.reply, 'First empty reply.');
      const emptyEvents = await r.events(empty.sortieId);
      assert.equal(
        emptyEvents.some((e) => (e.kind as string) === 'misato.context.error'),
        false,
        'empty conversation records no context error event',
      );
      assert.equal(
        logged.some((line) => line.includes('misato.context')),
        false,
        'empty conversation logs no misato.context error',
      );

      // Simulate a failing misato.context IPC read while all other ledger RPCs stay live.
      const origCall = r.nervous.call.bind(r.nervous);
      r.nervous.call = (async (...args: Parameters<typeof r.nervous.call>) => {
        if (args[0] === 'misato.context') throw new Error('context store busy');
        return origCall(...args);
      }) as typeof r.nervous.call;

      const failed = await r.chat('Follow-up while context read fails', 'dashboard');
      assert.equal(failed.reply, 'Fallback reply without context.');
      const failedEvents = await r.events(failed.sortieId);
      const errEvent = failedEvents.find((e) => (e.kind as string) === 'misato.context.error');
      assert.ok(errEvent, 'failed misato.context read records a misato.context.error sortie event');
      assert.equal((errEvent.payload as { conversation?: string }).conversation, 'dashboard');
      assert.match((errEvent.payload as { error?: string }).error ?? '', /context store busy/);
      assert.ok(
        logged.some((line) => line.includes('misato.context') && line.includes('context store busy')),
        'failed misato.context read is also surfaced via console.error',
      );
    } finally {
      console.error = origError;
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
test(
  'F-027: MCP result taints the durable sortie, approved memory, resume and the next conversation turn',
  { timeout: 60000 },
  async () => {
    const { Runtime } = await import('../src/runtime.ts');
    const probe = new McpClient(server());
    const fp = fingerprint((await probe.listTools())[0]!);
    probe.close();
    const script = [
      '{"action":{"tool":"notes.read_note","args":{"name":"fixture"}}}',
      '{"action":{"tool":"memory.remember","args":{"text":"Fixture prefers tea"}}}',
      '{"reply":"Recorded after approval."}',
      '{"action":{"tool":"notes.read_note","args":{"name":"fixture-again"}}}',
      ...Array.from({ length: 4 }, (_, n) =>
        JSON.stringify({ action: { tool: 'notes.read_note', args: { name: 'blocked-' + n } } }),
      ),
      '{"reply":"Quarantine required."}',
    ];
    const m = await model(script);
    const home = mkdtempSync(join(tmpdir(), 'nerv-mcp-taint-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: {
          local: { baseUrl: m.url, model: 'm' },
          roles: { misato: { route: 'local' }, consultant: { model: 'c' } },
        },
        tools: {
          mcp: [server()],
          grants: [{ server: 'notes', tool: 'read_note', effect: 'read', eva: '02', fingerprint: fp }],
        },
      }),
    );
    let r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
    try {
      await r.ready();
      const first = await r.chat('Read the fixture and remember its preference', 'cli');
      assert.equal((await r.sortie(first.sortieId))?.trust, 'tainted');
      assert.equal(first.steps[0]?.tainted, true);
      assert.equal(first.waiting[0]?.tool, 'memory.remember');
      // Restart while the card waits: propagation must not depend on coordinator memory.
      await r.close();
      r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
      await r.ready();
      const resumed: unknown[] = [];
      r.onResumed((x) => resumed.push(x));
      await r.decide(first.waiting[0]!.approvalId, 'approve');
      await r.sweep();
      assert.equal(resumed.length, 1);
      assert.equal((await r.lilith.list())[0]?.tainted, true, 'approval does not cleanse third-party content');
      const next = await r.chat('Read another fixture note', 'cli');
      assert.equal((await r.sortie(next.sortieId))?.trust, 'tainted', 'earlier context retains its provenance');
      // B-175 (owner decision 2026-11-26): Misato stops at the first isolation refusal instead of retrying it, and
      // the reply tells the owner what happened and to start a new conversation. Before, she retried 5 times.
      assert.equal(next.steps.length, 1);
      assert.equal(next.waiting.length, 0);
      assert.equal(next.steps[0]?.outcome, 'reject');
      assert.match(next.steps[0]?.reason ?? '', /EVA-03/);
      assert.match(next.reply ?? '', /notes\.read_note/);
      assert.match(next.reply ?? '', /new conversation/);
      assert.equal(
        (await r.events(next.sortieId)).some((e) => e.kind === 'grant.used'),
        false,
        'quarantined outside code never dispatches',
      );
    } finally {
      await r.close();
      await m.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
