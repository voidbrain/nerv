// B-665-T01: a changed app is registered again from its card, after the yes of the person at this Mac. launchd and the
// dialog of macOS are fakes here.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { appsApi } from '../src/apps-api.ts';
import { AppRegister, keepApp, lookAtApp } from '../src/apps-register.ts';
import { changeApps, readApps } from '../src/apps.ts';
import type { AppChange } from '../src/app-row.ts';
import { confirmAtMac, type OwnerQuestion } from '../src/owner-confirm.ts';
import type { AskingPage } from '../src/terminal-unguarded.ts';
import { mac, posix } from './fixtures/fake-mac.ts';
import { installStandIn } from './fixtures/stand-in-app/install.ts';

const NEW = 'f'.repeat(40);
const SOURCE = { 'checkout': '/invented/stand-in' };
const PAGE: AskingPage = { session: 'one', still: () => true };

/** The stand-in, registered, and then installed in another version folder by its own installer. */
function changed(t: TestContext, confirm?: (q: OwnerQuestion) => Promise<boolean>) {
  const m = mac(t);
  const newer = (more: Record<string, unknown> = {}) =>
    installStandIn(m.place.userHome, {
      folder: `versions/${NEW}`,
      app: { version: '2.0.0', source: { ...SOURCE, commit: NEW }, ...more },
    });
  newer();
  const asked: OwnerQuestion[] = [];
  const register = new AppRegister(
    m.runner,
    async (q) => {
      asked.push(q);
      return confirm ? confirm(q) : true;
    },
    () => [4317, 4319],
  );
  const api = appsApi(m.runner, 'darwin', undefined, register);
  const call = async (method: 'GET' | 'POST', body?: unknown, page: AskingPage | null = PAGE) => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [JSON.stringify(body)]), {
      method,
      headers: {},
      socket: { localPort: 1 },
    });
    const url = new URL('http://base/api/apps/standin/register');
    const answer = await api(req as unknown as IncomingMessage, url, page ?? undefined);
    return { status: answer.status, body: answer.body as Record<string, unknown> & { error?: string } };
  };
  const ask = async () => {
    const { seen } = (await call('GET')).body.change as AppChange;
    return { seen, ...((await call('POST', { seen })).body as { question: string; code: string }) };
  };
  const now = () => {
    const entry = readApps(m.place.home).get('standin');
    return entry?.kind === 'mac' ? entry.current : undefined;
  };
  return { m, newer, asked, call, ask, now };
}

test('B-665-T01: a changed app says what changed and is registered after the yes at the Mac', posix, async (t) => {
  const { m, asked, call, ask, now } = changed(t);
  assert.equal((await m.runner.row('standin'))?.state, 'changed');
  const change = (await call('GET')).body.change as AppChange;
  assert.equal(change.before, '1.2.0');
  assert.equal(change.version, '2.0.0');
  assert.match(change.folder, new RegExp(`/\\.standin/versions/${NEW}$`));
  assert.deepEqual(change.variables, ['STANDIN_PORT']);
  assert.equal(change.always, false);
  assert.match(change.data!, /\/\.standin\/data$/);
  assert.match(change.agent, /\.plist$/);
  assert.equal(change.update, undefined, 'it has no build file');
  assert.equal(change.sameWay, true, 'only the version is another');
  assert.doesNotMatch(JSON.stringify(change), /"4390"/, 'no value of a variable');

  const { seen, question, code } = await ask();
  assert.match(code, /^\d{4}$/);
  assert.equal(now(), 'app', 'a question registers nothing');
  const done = await call('POST', { seen, question });
  assert.equal(done.status, 200, done.body.error);
  assert.deepEqual(
    asked.map((q) => [q.what, q.code, q.folder]),
    [['register', code, 'standin 2.0.0']],
  );
  assert.equal(now(), `versions/${NEW}`);
  assert.equal((await m.runner.row('standin'))?.state, 'off', 'it can be opened again');
  assert.match(m.log().at(-1)!, /standin.*registered from the Apps page/);
});

test(
  'B-665-T01: without the yes, on a phone or with another page’s question nothing is registered',
  posix,
  async (t) => {
    const { call, ask, now, asked } = changed(t, async () => false);
    for (const method of ['GET', 'POST'] as const)
      assert.equal((await call(method, method === 'POST' ? { seen: 'x' } : undefined, null)).status, 403, method);
    const first = await ask();
    const other = await call(
      'POST',
      { seen: first.seen, question: first.question },
      { session: 'two', still: () => true },
    );
    assert.equal(other.status, 409);
    assert.equal(asked.length, 0, 'the Mac was not asked');
    const no = await call('POST', { seen: first.seen, question: first.question });
    assert.equal(no.status, 409);
    assert.match(no.body.error!, /not confirmed/);
    assert.equal(now(), 'app');
  },
);

test('B-665-T01: what changes after it was shown is not registered', posix, async (t) => {
  let swap = () => {};
  const { newer, call, ask, now } = changed(t, async () => {
    swap();
    return true;
  });
  const { seen } = (await call('GET')).body.change as AppChange;
  newer({ version: '2.0.1' });
  assert.equal((await call('POST', { seen })).status, 409, 'before the question');
  const next = await ask();
  swap = () => void newer({ name: 'Another' });
  const late = await call('POST', { seen: next.seen, question: next.question });
  assert.equal(late.status, 409);
  assert.match(late.body.error!, /changed/);
  assert.equal(now(), 'app');
});

test(
  'B-665-T01: an app that did not change, or that NERV does not know, is not registered from a page',
  posix,
  async (t) => {
    const m = mac(t);
    const register = new AppRegister(
      m.runner,
      async () => true,
      () => [],
    );
    await assert.rejects(register.look('standin', PAGE), /did not change/);
    await assert.rejects(register.look('nobody', PAGE), /No app/);
  },
);

test('B-665-T01: a page gone while the Mac asked is not registered', posix, async (t) => {
  let meanwhile = () => {};
  const { m, call, ask } = changed(t, async () => {
    meanwhile();
    return true;
  });
  let here = true;
  const page: AskingPage = { session: 'one', still: () => here };
  const first = await ask();
  meanwhile = () => void (here = false);
  assert.equal((await call('POST', { seen: first.seen, question: first.question }, page)).status, 403);
  assert.equal((await m.runner.row('standin'))?.state, 'changed');
});

test('B-665-T01: only an app that is still registered is written again', posix, async (t) => {
  const { m } = changed(t);
  const look = await lookAtApp(m.place, m.runner.probes, [], 'standin');
  changeApps(m.place.home, (apps) => apps.delete('standin'));
  assert.throws(
    () => keepApp(m.place, look, () => assert.fail('nothing was written'), true),
    /not registered any more/,
  );
  assert.equal(readApps(m.place.home).has('standin'), false);
});

test('B-665-T01: an app’s own words never fill the place of the digits in the dialog', async () => {
  const reasons: string[] = [];
  const confirm = confirmAtMac('en', async (_args, stdin) => {
    reasons.push(stdin!);
    return { status: 0, stdout: '{"ok":true}', stderr: '' };
  });
  await confirm({ what: 'register', folder: 'standin 2.0 {code}', code: '4821' });
  assert.match(reasons[0]!, /must show the code 4821/);
  assert.match(reasons[0]!, /2\.0 \{code\}/);
});
