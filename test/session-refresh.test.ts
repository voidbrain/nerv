// B-195: refreshing the /full dashboard must not lose the sign-in. The dashboard session (the token a login code
// was swapped for, 12 h) rides the tab's sessionStorage: it survives a refresh, dies with the tab, and is gone after
// its time. The pasted admin token stays memory-only; the paired device credential (localStorage nerv.device) is
// untouched. Neutral invented tokens; fakes for the browser storages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Session, type SessionDeps } from '../web/src/session.ts';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function deps(tab: ReturnType<typeof memoryStorage>, over: Partial<SessionDeps> = {}): SessionDeps {
  return {
    fetch: async () => new Response('{}', { status: 500 }),
    appStorage: () => memoryStorage(),
    tabStorage: () => tab,
    installed: false,
    userAgent: 'Mozilla/5.0 (Macintosh)',
    ...over,
  };
}

const codeResponse =
  (token: string): typeof fetch =>
  async () =>
    new Response(JSON.stringify({ token }), { status: 200, headers: { 'content-type': 'application/json' } });

test('B-195: a dashboard session swapped from a login code is restored after a refresh, without a new exchange', async () => {
  const sessionToken = 'a'.repeat(64);
  const tab = memoryStorage();
  let fetchCalls = 0;
  const first = new Session(deps(tab, { fetch: codeResponse(sessionToken) }));
  assert.equal(await first.exchange('c'.repeat(32)), null);
  assert.ok(tab.map.size, 'the dashboard session was kept for this tab');
  const reloaded = new Session(
    deps(tab, {
      fetch: async () => {
        fetchCalls++;
        return new Response('{}', { status: 500 });
      },
    }),
  );
  await reloaded.start(null);
  assert.equal(reloaded.token(), sessionToken, 'the refresh keeps the sign-in');
  assert.equal(fetchCalls, 0, 'restoring needs no request');
});

test('B-195: a pasted admin token stays memory-only', async () => {
  const tab = memoryStorage();
  const session = new Session(deps(tab));
  await session.signIn('t'.repeat(32));
  assert.equal(session.token(), 't'.repeat(32));
  assert.equal(tab.map.size, 0, 'nothing of the admin token reaches the tab storage');
});

test('B-195: a dashboard session older than 12 h is dropped and cleaned', async () => {
  const tab = memoryStorage();
  const first = new Session(deps(tab, { fetch: codeResponse('b'.repeat(64)) }));
  await first.exchange('c'.repeat(32));
  const key = [...tab.map.keys()][0]!;
  tab.map.set(key, JSON.stringify({ token: 'b'.repeat(64), expires: Date.now() - 1000 }));
  const reloaded = new Session(deps(tab));
  await reloaded.start(null);
  assert.equal(reloaded.token(), '', 'an expired session does not sign in');
  assert.equal(tab.map.size, 0, 'the expired entry is gone');
});

test('B-195: ending the credential clears the kept dashboard session', async () => {
  const tab = memoryStorage();
  const session = new Session(deps(tab, { fetch: codeResponse('d'.repeat(64)) }));
  await session.exchange('c'.repeat(32));
  session.end();
  assert.equal(tab.map.size, 0, 'a 401 ends the kept session too');
});

test('B-195: a paired device still signs the installed app in, and the session storage stays out of it', async () => {
  const app = memoryStorage();
  app.map.set('nerv.device', 'e'.repeat(64));
  const tab = memoryStorage();
  const session = new Session(deps(tab, { appStorage: () => app, installed: true }));
  await session.start(null);
  assert.equal(session.token(), 'e'.repeat(64), 'the device credential signs in as before');
  assert.equal(session.paired(), true);
  assert.equal(tab.map.size, 0, 'a device sign-in is not kept as a dashboard session');
});

test('B-607: the same change pressed again while it is on its way is sent once; another one between them is not lost', async () => {
  const sent: string[] = [];
  const answers: (() => void)[] = [];
  const session = new Session(
    deps(memoryStorage(), {
      fetch: async (_url, init) => {
        sent.push(String(init?.body));
        await new Promise<void>((done) => answers.push(done));
        return new Response(JSON.stringify({ n: sent.length }), {
          headers: { 'content-type': 'application/json' },
        });
      },
    }),
  );
  await session.signIn('t'.repeat(32));
  const press = (body: string) => session.request('memory/1/share', { method: 'POST', body });
  const twice = [press('on'), press('on')];
  assert.deepEqual(sent, ['on']);
  answers.shift()!();
  const [first, second] = await Promise.all(twice);
  assert.deepEqual(second, first, 'both presses get the one answer');
  // Answered: the next press is a new one. On, off and on again are three changes, so the last one wins.
  const three = [press('on'), press('off'), press('on')];
  assert.deepEqual(sent, ['on', 'on', 'off', 'on']);
  for (const answer of answers.splice(0)) answer();
  await Promise.all(three);
});
