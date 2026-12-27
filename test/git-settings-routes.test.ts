// F-239-T02: from the page's answer about a repository's Git settings to the file, through the real processes: only the
// signed-in owner, on the dashboard or a paired phone, reads the question and answers it. Invented data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { communicationGraph } from '../src/rpc.ts';
import { makeServer } from '../src/server.ts';
import { gitProject } from './fixtures/git-project.ts';
import { setup } from './fixtures/watch-runtime.ts';

const TOKEN = 't'.repeat(32);
const skip = process.platform === 'win32';

async function base(t: TestContext, deny: string[] = []) {
  const p = gitProject();
  t.after(() => p.remove());
  const fixture = await setup([], { triggers: [] });
  t.after(() => fixture.close());
  const { home } = fixture;
  const repo = p.primary;
  const file = join(home, 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(
    file,
    JSON.stringify({ ...config, codingRepos: [{ id: 'relay', localPath: repo, defaultBranch: 'main' }] }),
  );
  if (deny.length) writeFileSync(join(home, 'scrolls.json'), JSON.stringify({ deny }), { mode: 0o600 });
  await fixture.restart();
  const shared = join(realpathSync(repo), '.git');
  const script = join(home, 'stop.ts');
  const from = JSON.stringify(new URL('../src/shared-git-config.ts', import.meta.url).href);
  writeFileSync(
    script,
    `import { joinSharedConfig } from ${from};
await joinSharedConfig(${JSON.stringify(shared)}, 'coding/cut', ${JSON.stringify(home)});
process.exit(9);
`,
  );
  assert.throws(() => execFileSync(process.execPath, [script], { stdio: 'pipe' }), { status: 9 });
  const before = readFileSync(join(shared, 'config'), 'utf8');
  const now = `${before}[invented]\n\ta = private-value\n`;
  writeFileSync(join(shared, 'config'), now);
  const server = makeServer(fixture.runtime, TOKEN, {});
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
  });
  const call = async (path: string, bearer: string, value?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/${path}`, {
      ...(value !== undefined && { method: 'POST', body: JSON.stringify(value) }),
      headers: { ...(bearer && { authorization: `Bearer ${bearer}` }), 'content-type': 'application/json' },
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const session = String(
    (await call('session/exchange', '', { code: (await call('session/codes', TOKEN, {})).body.code })).body.token,
  );
  const { code } = (await call('device/codes', session, {})).body;
  const phone = String((await call('device/pair', '', { code, name: 'Phone' })).body.token);
  const question = async (bearer: string) =>
    ((await call('git-settings', bearer)).body.questions as { repo: string; id: string }[])[0];
  return {
    ...fixture,
    call,
    session,
    phone,
    before,
    now,
    question,
    config: () => readFileSync(join(shared, 'config'), 'utf8'),
  };
}

test('the admin token and nobody read no question and answer none; the phone does both', { skip }, async (t) => {
  const b = await base(t);
  const q = await b.question(b.session);
  assert.equal(q!.repo, 'relay');
  const answer = { repo: 'relay', id: q!.id, answer: 'restore' };
  for (const [bearer, status] of [
    [TOKEN, 403],
    ['', 401],
  ] as const) {
    assert.equal((await b.call('git-settings', bearer)).status, status);
    assert.equal((await b.call('git-settings', bearer, answer)).status, status);
  }
  assert.equal(b.config(), b.now);
  assert.equal((await b.call('git-settings', b.phone, { ...answer, id: 'other' })).status, 409);
  assert.equal((await b.call('git-settings', b.phone, { ...answer, answer: 'both' })).status, 400);
  assert.equal((await b.call('git-settings', b.phone, { ...answer, more: 1 })).status, 400);
  assert.equal(b.config(), b.now);
  assert.equal((await b.call('git-settings', b.phone, answer)).status, 200);
  assert.equal(b.config(), b.before);
  assert.equal(await b.question(b.session), undefined);
  const tables = b.read<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type = 'table'`);
  const kept = JSON.stringify(tables.map(({ name }) => b.read(`SELECT * FROM "${name}"`)));
  assert.ok(kept.includes('git.settings') && kept.includes('restore') && kept.includes('Phone'), 'the ledger has it');
  assert.ok(!kept.includes('private-value'));
});

test("the owner's rules refuse an answer before anything changes", { skip }, async (t) => {
  const b = await base(t, ['git.settings']);
  const q = await b.question(b.session);
  const got = await b.call('git-settings', b.session, { repo: 'relay', id: q!.id, answer: 'restore' });
  assert.equal(got.status, 403);
  assert.equal(b.config(), b.now);
});

test('no program, model or queue has a way to it: only the process that serves the page asks for it', () => {
  const edges = communicationGraph.filter((e) =>
    (e.methods as readonly string[]).some((m) => m.startsWith('gitSettings.')),
  );
  assert.deepEqual(
    edges.map((e) => `${e.from}>${e.to}`),
    ['coordinator>nervous'],
  );
});
