// B-641: the NERV pages of a browser share few streams, so a press always finds a free request. With Node's own Web Locks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followJob } from '../web/src/job-stream.ts';
import type { Session } from '../web/src/session.ts';
import { inFreePlace, inNextPlace, type Locks } from '../web/src/stream-slots.ts';

const places = (name: string) => ({ name: `${name}-${process.pid}`, places: 2 });
const held = () => {
  let end = () => {};
  const until = new Promise<void>((done) => (end = done));
  return { read: () => until, end: () => end() };
};
const soon = () => new Promise((done) => setTimeout(done, 20));

test('a full set of places refuses a read that does not wait, and takes it once one is free', async () => {
  const of = places('free');
  const [a, b] = [held(), held()];
  const first = inFreePlace(of, a.read);
  await soon();
  const second = inFreePlace(of, b.read);
  await soon();
  let ran = 0;
  const count = async () => void ran++;
  assert.equal(await inFreePlace(of, count), false);
  assert.equal(ran, 0);
  a.end();
  assert.equal(await first, true);
  assert.equal(await inFreePlace(of, count), true);
  b.end();
  await second;
});

test('a read that waits takes the first free place, once, and says while it waits', async () => {
  const of = places('next');
  const [a, b] = [held(), held()];
  const said: boolean[] = [];
  const { signal } = new AbortController();
  void inNextPlace(of, signal, () => {}, a.read);
  await soon();
  const second = inNextPlace(of, signal, () => {}, b.read);
  await soon();
  let ran = 0;
  const third = inNextPlace(
    of,
    signal,
    (on) => said.push(on),
    async () => void ran++,
  );
  await soon();
  assert.deepEqual([ran, said], [0, [true]]);
  b.end();
  await Promise.all([second, third]);
  assert.equal(ran, 1);
  assert.equal(said.at(-1), false);
  a.end();
});

test('nobody waits any more: it never reads, and holds no place', async () => {
  const of = places('gone');
  const [a, b] = [held(), held()];
  const page = new AbortController();
  const one = inFreePlace(of, a.read);
  await soon();
  const two = inFreePlace(of, b.read);
  await soon();
  let ran = 0;
  const third = inNextPlace(
    of,
    page.signal,
    () => {},
    async () => void ran++,
  );
  await soon();
  page.abort();
  await third;
  a.end();
  b.end();
  await Promise.all([one, two]);
  await soon();
  assert.equal(ran, 0);
  assert.equal(await inFreePlace(of, async () => {}), true);
});

test('nobody waits any more while it looks for a free place: it ends at once and says nothing', async () => {
  const of = places('early');
  const [a, b] = [held(), held()];
  const page = new AbortController();
  const one = inFreePlace(of, a.read);
  await soon();
  const two = inFreePlace(of, b.read);
  await soon();
  const said: boolean[] = [];
  let ended = false;
  const third = inNextPlace(
    of,
    page.signal,
    (on) => said.push(on),
    async () => {},
  ).then(() => (ended = true));
  // The page is hidden before the browser has answered whether a place is free.
  page.abort();
  await soon();
  const inTime = ended;
  a.end();
  b.end();
  await Promise.all([one, two, third]);
  assert.equal(inTime, true, 'it does not wait for the places of others');
  assert.equal(said.includes(true), false);
});

test('without Web Locks a page reads as before; a failed read is told', async () => {
  let ran = 0;
  const none = undefined as unknown as Locks;
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  assert.equal(await inFreePlace(places('none'), async () => void ran++, none), true);
  await inNextPlace(
    places('none'),
    new AbortController().signal,
    () => {},
    async () => void ran++,
    none,
  );
  assert.equal(ran, 2);
  await assert.rejects(
    inFreePlace(places('none'), async () => Promise.reject(new Error('broke')), none),
    /broke/,
  );
});

test('a hidden page gives its stream back and goes on where it was once it is shown', async () => {
  const page = Object.assign(new EventTarget(), { hidden: false });
  Object.defineProperty(globalThis, 'document', { value: page, configurable: true });
  const turn = (hidden: boolean) => {
    page.hidden = hidden;
    page.dispatchEvent(new Event('visibilitychange'));
  };
  const asked: { url: string; signal: AbortSignal }[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const signal = init.signal!;
    asked.push({ url, signal });
    const body = new ReadableStream({ start: (c) => signal.addEventListener('abort', () => c.error(signal.reason)) });
    return new Response(body);
  }) as typeof fetch;
  const session = { token: () => 'a' } as unknown as Session;
  const end = new AbortController();
  let refused = false;
  let offset = 0;
  try {
    const reader = {
      offset: () => offset,
      missing: (why: string) => void (refused ||= why === 'refused'),
      event: () => {},
    };
    const following = followJob(session, 'job', end.signal, reader, undefined);
    await soon();
    assert.equal(asked.length, 1);
    offset = 7;
    turn(true);
    await soon();
    assert.equal(asked[0]!.signal.aborted, true);
    assert.equal(asked.length, 1, 'nothing is asked while it is hidden');
    turn(false);
    await soon();
    assert.equal(asked.length, 2);
    assert.match(asked[1]!.url, /after=7$/);
    assert.equal(refused, false, 'hidden is no failure');
    end.abort();
    await following;
  } finally {
    globalThis.fetch = real;
    Reflect.deleteProperty(globalThis, 'document');
  }
});
