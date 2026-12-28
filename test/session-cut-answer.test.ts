// B-639: an answer that breaks off is a failed request, never a good empty one: a page that took it as good failed on
// what it did not hold, as the Database window did with its list of files.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestError, Session, type SessionDeps } from '../web/src/session.ts';

const session = (answer: () => Response) => {
  const deps: SessionDeps = {
    fetch: async () => answer(),
    appStorage: () => undefined,
    tabStorage: () => undefined,
    installed: false,
    userAgent: 'test',
  };
  return new Session(deps);
};
/** The head arrives, then the body ends with `error` halfway. */
const cut =
  (error: Error, status = 200) =>
  () =>
    new Response(
      new ReadableStream({
        start: (c) => c.enqueue(new TextEncoder().encode('{"files":["parts')),
        pull: (c) => c.error(error),
      }),
      { status, headers: { 'Content-Type': 'application/json' } },
    );
const post = { method: 'POST', body: '{}' };

for (const [how, error] of [
  ['the connection breaks', new TypeError('network error')],
  ['the page ends it', new DOMException('The operation was aborted.', 'AbortError')],
] as const)
  test(`B-639: an answer cut halfway because ${how} is a failed request`, async () => {
    for (const init of [undefined, post])
      await assert.rejects(session(cut(error)).request('databases/files', init), (e) => {
        assert.ok(e instanceof RequestError);
        assert.equal(e.status, 0);
        return true;
      });
  });

test('B-639: a whole answer without JSON stays an empty one, and a refusal cut halfway keeps its status', async () => {
  assert.deepEqual(await session(() => new Response('')).request('x', post), {});
  await assert.rejects(
    session(cut(new TypeError('network error'), 409)).request('x', post),
    (e) => e instanceof RequestError && e.status === 409,
  );
});
