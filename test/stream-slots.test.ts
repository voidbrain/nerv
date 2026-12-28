// B-641: the NERV pages of a browser share few streams, so a press always finds a free request. With Node's own Web Locks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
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
