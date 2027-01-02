// F-131-T01: quick commands run a granted MCP read as an owner action through the gate (docs/reviews/F-131-design-review.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { fileURLToPath } from 'node:url';
import { McpClient, fingerprint, type McpStdioServer, type ToolGrant } from '../src/mcp.ts';
import { makeServer } from '../src/server.ts';
import { NativeAuth, initializeNativeTLS } from '../src/native-auth.ts';
import { Store } from '../src/store.ts';
import { validateQuickCommands, type QuickCommand } from '../src/quick-commands.ts';

const FAKE = fileURLToPath(new URL('./fixtures/fake-mcp.mjs', import.meta.url));
const TOKEN = 'quick-commands-test-token-not-a-secret';
const shelf = { id: 'shelf', label: 'Show shelf', server: 'notes', tool: 'show_shelf', args: {} };
const SHELF = {
  surface: 'table',
  title: 'Shelf',
  rows: [{ item: 'Example cell', count: 4 }],
  link: 'https://example.invalid/shelf',
};

async function fingerprints(): Promise<Record<string, string>> {
  const probe = new McpClient({ id: 'notes', command: process.execPath, args: [FAKE, '--quick'] });
  try {
    return Object.fromEntries((await probe.listTools()).map((t) => [t.name, fingerprint(t)]));
  } finally {
    probe.close();
  }
}

/** One base: a fake MCP server with read grants, the Scrolls and saved quick commands; `edit` rewrites config.json. */
async function base(scrolls?: object) {
  const { Runtime } = await import('../src/runtime.ts');
  const home = mkdtempSync(join(tmpdir(), 'nerv-quick-'));
  const log = join(home, 'calls.log');
  const fp = await fingerprints();
  const srv = (id: string): McpStdioServer => ({
    id,
    command: process.execPath,
    args: [FAKE, '--quick', `--log=${log}`],
  });
  const grant = (tool: string, more: Partial<ToolGrant> = {}): ToolGrant => ({
    server: 'notes',
    tool,
    effect: 'read',
    eva: '00',
    fingerprint: fp[tool]!,
    ...more,
  });
  const initial = {
    mcp: [srv('notes'), srv('vault')] as (McpStdioServer & { off?: true })[],
    grants: [
      grant('show_shelf'),
      grant('show_trip'),
      grant('read_note'),
      grant('slow_read'),
      grant('fail_read'),
      grant('delete_note', { effect: 'irreversible' }),
      grant('gone_tool', { fingerprint: 'f'.repeat(16) }),
      grant('read_note', { server: 'vault', eva: '03' }),
    ],
  };
  const write = (tools: typeof initial, quickCommands?: QuickCommand[]) => {
    const current = existsSync(join(home, 'config.json'))
      ? (JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>)
      : {};
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        models: { local: { baseUrl: 'http://127.0.0.1:9', model: 'm' } },
        tools,
        ...(quickCommands ? { quickCommands } : current.quickCommands ? { quickCommands: current.quickCommands } : {}),
      }),
      { mode: 0o600 },
    );
  };
  write(initial);
  if (scrolls) writeFileSync(join(home, 'scrolls.json'), JSON.stringify(scrolls), { mode: 0o600 });
  const r = new Runtime(join(home, 'nerv.sqlite'), undefined, home);
  await r.ready();
  return {
    r,
    home,
    initial,
    grant,
    write,
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []),
    close: async () => {
      await r.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test(
  'F-131-T01 join: a saved quick command runs through HTTP, the gate and the tools process and returns the structured answer unchanged',
  { timeout: 60000 },
  async () => {
    const b = await base();
    const server = makeServer(b.r, TOKEN);
    try {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/quick-commands`;
      const call = async (path: string, method = 'GET', payload?: unknown, token: string | null = TOKEN) => {
        const res = await fetch(at + path, {
          method,
          headers: {
            ...(token ? { authorization: 'Bearer ' + token } : {}),
            'content-type': 'application/json',
          },
          ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
        });
        return { status: res.status, value: (await res.json()) as Record<string, unknown> };
      };
      // Auth (review test 6): nothing without a token.
      assert.equal((await call('', 'GET', undefined, null)).status, 401);
      assert.equal((await call('/shelf/run', 'POST', {}, null)).status, 401);
      const approvalsBefore = (await b.r.approvals()).length;
      const saved = await call('', 'PUT', { commands: [shelf] });
      assert.equal(saved.status, 200, JSON.stringify(saved.value));
      const listed = await call('');
      assert.deepEqual(listed.value.commands, [{ ...shelf, available: true }]);
      const ran = await call('/shelf/run', 'POST', {});
      assert.equal(ran.status, 200, JSON.stringify(ran.value));
      assert.deepEqual(ran.value.result, { text: 'Shelf: 4 example cells.', structured: SHELF });
      const sortieId = ran.value.sortieId as string;
      const ev = await b.r.events(sortieId, 0, 50);
      const ballot = ev.find((e) => e.kind === 'ballot')!.payload as { pattern: string; outcome: string };
      assert.equal(ballot.pattern, 'green');
      assert.equal(ballot.outcome, 'grant');
      assert.ok(
        ev.some((e) => e.kind === 'grant.used'),
        'the single-use grant was used',
      );
      const done = ev.find((e) => e.kind === 'action.done');
      assert.ok(done, 'the action finished in the ledger');
      // Owner 2026-12-15: the log keeps the text a quick command returned, as chat does.
      assert.ok(
        JSON.stringify((done.payload as { result: unknown }).result).includes('Shelf: 4 example cells.'),
        'the ledger entry holds the returned text',
      );
      const sortie = await b.r.sortie(sortieId);
      assert.equal(sortie?.status, 'done');
      assert.equal(sortie?.title, 'Quick command: Show shelf');
      // Review test 4: the run request carries only the command id.
      const widened = await call('/shelf/run', 'POST', { tool: 'delete_note', args: { name: 'x' } });
      assert.equal(widened.status, 400);
      assert.deepEqual(b.calls(), ['show_shelf'], 'a widened request never reaches the tools process');
      assert.equal((await call('/nope/run', 'POST', {})).status, 404);
      // Review test 7: no approval card from a button.
      assert.equal((await b.r.approvals()).length, approvalsBefore);
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
      await b.close();
    }
  },
);

test('F-131-T01: the saved list is validated on shape: extra keys, oversized args and duplicate ids are refused', () => {
  assert.deepEqual(validateQuickCommands([shelf]), [shelf]);
  assert.throws(() => validateQuickCommands([{ ...shelf, extra: 1 }]), /Invalid quick commands/);
  assert.throws(() => validateQuickCommands([{ ...shelf, args: { blob: 'x'.repeat(9000) } }]), /8192 bytes/);
  assert.throws(() => validateQuickCommands([shelf, { ...shelf, label: 'Again' }]), /once/);
  assert.throws(() => validateQuickCommands([{ ...shelf, args: [] }]), /Invalid quick commands/);
  assert.throws(() => validateQuickCommands([{ ...shelf, label: '<b>x</b>' }]), /Invalid quick commands/);
});

test(
  'F-131-T01 save: an unknown server or tool, an ungranted, non-read or EVA-03 tool is refused with its reason',
  { timeout: 60000 },
  async () => {
    const b = await base();
    try {
      const refused = async (cmd: Partial<QuickCommand>, why: RegExp) =>
        assert.rejects(b.r.saveQuickCommands([{ ...shelf, ...cmd }]), why);
      await refused({ server: 'nowhere' }, /no MCP server nowhere/);
      await refused({ tool: 'gone_tool' }, /does not offer gone_tool/);
      await refused({ tool: 'no_such_tool' }, /not granted/);
      await refused({ tool: 'delete_note' }, /granted as irreversible/);
      await refused({ server: 'vault', tool: 'read_note' }, /EVA-03/);
      assert.equal((await b.r.quickCommands()).length, 0, 'nothing was saved');
      // A saved command that has since become unavailable stays in the list, marked with why.
      await b.r.saveQuickCommands([shelf]);
      b.write({ ...b.initial, grants: b.initial.grants.filter((g) => g.tool !== 'show_shelf') });
      assert.deepEqual(await b.r.quickCommands(), [
        { ...shelf, available: false, reason: 'notes.show_shelf is not granted' },
      ]);
      await b.r.saveQuickCommands([shelf, { ...shelf, id: 'trip', label: 'Show trip', tool: 'show_trip' }]);
      assert.equal((await b.r.quickCommands()).length, 2, 'an unchanged saved command is kept as it is');
    } finally {
      await b.close();
    }
  },
);

test(
  'F-131-T01 run: a revoked, rewritten, changed, switched-off or Blue tool is refused before the gate; Scrolls deny records a reject',
  { timeout: 90000 },
  async () => {
    const b = await base({ blue: ['notes.read_note'], deny: ['notes.show_trip'] });
    try {
      const approvalsBefore = (await b.r.approvals()).length;
      const note = { id: 'note', label: 'Read note', server: 'notes', tool: 'read_note', args: { name: 'shelf' } };
      const trip = { id: 'trip', label: 'Show trip', server: 'notes', tool: 'show_trip', args: {} };
      await b.r.saveQuickCommands([shelf, trip]);
      // read_note is Blue in the Scrolls: the save check is the grant's; the run's preflight refuses it.
      b.write(b.initial, [shelf, trip, note]);
      const refused = async (id: string, why: RegExp) => {
        const out = await b.r.runQuickCommand(id);
        assert.equal(out.ran, false, JSON.stringify(out));
        assert.match(out.reason ?? '', why);
        return out;
      };
      const blue = await refused('note', /Pattern blue/);
      assert.equal((await b.r.sortie(blue.sortieId!))?.status, 'failed');
      assert.equal(
        (await b.r.events(blue.sortieId!, 0, 50)).filter((e) => e.kind === 'ballot').length,
        0,
        'refused before propose',
      );
      const denied = await refused('trip', /./);
      const ballot = (await b.r.events(denied.sortieId!, 0, 50)).find((e) => e.kind === 'ballot')!.payload as {
        outcome: string;
      };
      assert.equal(ballot.outcome, 'reject', 'the Scrolls deny is a recorded reject');
      assert.equal((await b.r.sortie(denied.sortieId!))?.status, 'failed');
      const without = (pred: (g: ToolGrant) => boolean, change: (g: ToolGrant) => ToolGrant | undefined) =>
        b.write({
          ...b.initial,
          grants: b.initial.grants.flatMap((g) => (pred(g) ? (change(g) ?? []) : [g])),
        });
      const isShelf = (g: ToolGrant) => g.server === 'notes' && g.tool === 'show_shelf';
      without(isShelf, () => undefined);
      await refused('shelf', /not granted/);
      without(isShelf, (g) => ({ ...g, effect: 'write-local' }));
      await refused('shelf', /granted as write-local/);
      without(isShelf, (g) => ({ ...g, fingerprint: '0'.repeat(16) }));
      await refused('shelf', /changed since it was granted/);
      b.write({ ...b.initial, mcp: b.initial.mcp.map((s) => (s.id === 'notes' ? { ...s, off: true } : s)) });
      await refused('shelf', /module is off/);
      assert.deepEqual(b.calls(), [], 'no refused command reached the tools process');
      assert.equal((await b.r.approvals()).length, approvalsBefore, 'no approval card from a button');
    } finally {
      await b.close();
    }
  },
);

test(
  'F-131-T01 run: a slow server gives a bounded error, a failing one its error; both close the sortie as failed',
  { timeout: 60000 },
  async () => {
    const b = await base();
    try {
      const approvalsBefore = (await b.r.approvals()).length;
      await b.r.saveQuickCommands([
        { id: 'slow', label: 'Slow', server: 'notes', tool: 'slow_read', args: {} },
        { id: 'fail', label: 'Fail', server: 'notes', tool: 'fail_read', args: {} },
      ]);
      const slow = await b.r.runQuickCommand('slow', 1000);
      assert.equal(slow.ran, true);
      // The answer itself names the limit that ended the wait: not the server's two minutes, and not the 20 s a command
      // has by itself. No clock of the test's own: a slow PC takes long for all that comes before the call.
      assert.match(slow.error ?? '', /tools\.call timed out after 1000 ms/);
      assert.equal((await b.r.sortie(slow.sortieId!))?.status, 'failed');
      const fail = await b.r.runQuickCommand('fail');
      assert.equal(fail.error, 'The shelf sensor is offline.');
      assert.equal((await b.r.sortie(fail.sortieId!))?.status, 'failed');
      assert.equal((await b.r.approvals()).length, approvalsBefore);
    } finally {
      await b.close();
    }
  },
);

test('F-131-T01 auth: a native read-only client may not list, save or run quick commands', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-quick-tls-'));
  const tls = initializeNativeTLS(dir);
  const store = new Store(':memory:'),
    auth = new NativeAuth(dir),
    root = 'r'.repeat(32);
  const server = makeServer(store, root, {
    tls,
    native: { auth, fingerprint: tls.fingerprint, port: 4319, webPort: 4317 },
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const port = (server.address() as { port: number }).port;
  const call = (path: string, method: string, token: string, payload?: object): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
          ca: tls.cert,
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode!));
        },
      );
      req.on('error', reject);
      req.end(payload ? JSON.stringify(payload) : undefined);
    });
  try {
    const ticket = auth.issue('Phone');
    const token = auth.claim(ticket.ticket).token;
    assert.equal(await call('/api/quick-commands/shelf/run', 'POST', token, {}), 403);
    assert.equal(await call('/api/quick-commands', 'PUT', token, { commands: [] }), 403);
    assert.equal(await call('/api/quick-commands', 'GET', token), 403);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    auth.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  'F-131-T01 security review: Scrolls that change between the preview and the gate leave no pending card and no unused grant',
  { timeout: 60000 },
  async () => {
    // read_note is Blue in the Scrolls; the preview below answers as the Scrolls stood a moment earlier (Green).
    const b = await base({ blue: ['notes.read_note'] });
    try {
      const note = { id: 'note', label: 'Read note', server: 'notes', tool: 'read_note', args: { name: 'shelf' } };
      await b.r.saveQuickCommands([note]);
      const approvalsBefore = (await b.r.approvals(20)).length;
      const call = b.r.nervous.call.bind(b.r.nervous);
      b.r.nervous.call = (async (...args: Parameters<typeof call>) =>
        args[0] === 'actions.preview' ? { pattern: 'green', effect: 'read' } : call(...args)) as typeof call;
      const out = await b.r.runQuickCommand('note');
      b.r.nervous.call = call;
      assert.equal(out.ran, false, JSON.stringify(out));
      const ev = await b.r.events(out.sortieId!, 0, 50);
      const ballot = ev.find((e) => e.kind === 'ballot')!.payload as { outcome: string };
      assert.equal(ballot.outcome, 'approval', 'the gate asked for a card');
      assert.equal((await b.r.approvals(20)).length, approvalsBefore, 'the card was stood down, none stays pending');
      assert.ok(!ev.some((e) => e.kind === 'grant.issued'), 'no grant was issued');
      assert.notEqual((await b.r.sortie(out.sortieId!))?.status, 'open');
      assert.deepEqual(b.calls(), [], 'nothing reached the tools process');
    } finally {
      await b.close();
    }
  },
);
