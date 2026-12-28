// B-468-T01: a recipe card's photos, read with the sign-in and shown as addresses of this page only. Neutral data.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestError, Session } from '../web/src/session.ts';
import { NOT_YET, SurfacePhotos } from '../web/src/surface-photos.ts';

const recipe = (...urls: string[]) => ({
  version: 1,
  component: 'nerv-recipe-card',
  props: { title: 'Oat cake', category: 'recipes', body: 'Oats', photos: urls.map((url) => ({ id: url, url })) },
});
const settle = () => new Promise((done) => setTimeout(done, 5));

/** The photos with reads the test answers itself, and the page's own addresses that are held. */
function photos() {
  const asked: string[] = [];
  const answers = new Map<string, { give: () => void; fail: (status: number) => void; signal: AbortSignal }>();
  const held = new Set<string>();
  const all = new SurfacePhotos(
    (path, signal) =>
      new Promise<Blob>((done, fail) => {
        asked.push(path);
        answers.set(path, {
          give: () => done(new Blob([path])),
          fail: (status) => fail(new RequestError(status, 'no')),
          signal,
        });
      }),
    {
      createObjectURL: () => {
        const url = `blob:here/${asked.length}-${held.size}`;
        held.add(url);
        return url;
      },
      revokeObjectURL: (url) => void held.delete(url),
    },
  );
  return { all, asked, held, answer: (path: string) => answers.get(path)! };
}

test('B-468: only /api/photos/<id> of a recipe card is read with the sign-in', async () => {
  const { all, asked } = photos();
  const bad = [
    'https://example.org/api/photos/a',
    '//example.org/api/photos/a',
    '/api/photos/../sorties',
    '/api/photos/a?x=1',
    '/api/photos/a/b',
    '/api/photos/',
    '/api/sorties',
    'blob:here/a',
    'data:image/png;base64,AA',
  ];
  all.show([recipe(...bad), { ...recipe('/api/photos/other'), component: 'nerv-image-choice-card' }, null, 'x', {}]);
  await settle();
  assert.deepEqual(asked, []);
  assert.deepEqual(all.sources(), {});
});

test('B-468: a photo is asked once; until it comes the page has an address that asks the service for nothing', async () => {
  const { all, asked, held, answer } = photos();
  all.show([recipe('/api/photos/a'), recipe('/api/photos/a')]);
  assert.deepEqual(all.sources(), { '/api/photos/a': NOT_YET });
  assert.match(NOT_YET, /^data:/);
  await settle();
  all.show([recipe('/api/photos/a')]);
  answer('/api/photos/a').give();
  await settle();
  assert.deepEqual(asked, ['/api/photos/a']);
  assert.deepEqual(Object.values(all.sources()), [...held]);
  assert.match(all.sources()['/api/photos/a']!, /^blob:/);
});

test('B-468: a slow card never replaces a newer one, and what is not shown any more is let go', async () => {
  const { all, asked, held, answer } = photos();
  all.show([recipe('/api/photos/slow')]);
  await settle();
  const slow = answer('/api/photos/slow');
  all.show([recipe('/api/photos/new')]);
  assert.equal(slow.signal.aborted, true, 'the older read ends');
  slow.give();
  await settle();
  answer('/api/photos/new').give();
  await settle();
  assert.deepEqual(asked, ['/api/photos/slow', '/api/photos/new']);
  assert.deepEqual(Object.keys(all.sources()), ['/api/photos/new']);
  assert.equal(held.size, 1, 'the late image holds no memory');
  all.show([]);
  assert.equal(held.size, 0);
  assert.deepEqual(all.sources(), {});
});

test('B-468: photos are read one after another, so a press still has a free request', async () => {
  const { all, asked, answer } = photos();
  all.show([recipe('/api/photos/a', '/api/photos/b', '/api/photos/c')]);
  await settle();
  assert.deepEqual(asked, ['/api/photos/a']);
  answer('/api/photos/a').give();
  await settle();
  assert.deepEqual(asked, ['/api/photos/a', '/api/photos/b']);
});

test('B-468: a photo that did not come is asked again with the next change, one that is gone is not', async () => {
  for (const [status, times] of [
    [0, 2],
    [503, 2],
    [404, 1],
    [401, 1],
  ] as const) {
    const { all, asked, answer } = photos();
    all.show([recipe('/api/photos/a')]);
    await settle();
    answer('/api/photos/a').fail(status);
    await settle();
    assert.deepEqual(
      all.sources(),
      { '/api/photos/a': NOT_YET },
      'its words stay, and no request goes without a sign-in',
    );
    all.show([recipe('/api/photos/a')]);
    await settle();
    assert.equal(asked.length, times, `after ${status}`);
  }
});

test('B-468: the sign-in goes in the header, never in the address, and an error is no photo', async () => {
  const calls: [string, RequestInit][] = [];
  let status = 200;
  const session = new Session({
    fetch: async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      return new Response('x', { status });
    },
    tabStorage: () => null,
    appStorage: () => null,
    installed: () => false,
  } as unknown as ConstructorParameters<typeof Session>[0]);
  session.token.set('t'.repeat(32));
  const signal = new AbortController().signal;
  assert.equal(await (await session.photo('/api/photos/a', signal)).text(), 'x');
  assert.equal(calls[0]![0], '/api/photos/a');
  assert.equal(new Headers(calls[0]![1].headers).get('authorization'), 'Bearer ' + 't'.repeat(32));
  status = 404;
  await assert.rejects(session.photo('/api/photos/a', signal), (e) => e instanceof RequestError && e.status === 404);
});
