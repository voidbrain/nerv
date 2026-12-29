import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASES_KEY, BaseSwitch, CHOICE_KEY } from '../web/src/base-switch.ts';

// F-163-T01: the phone's base switcher with invented bases and fake fetch/storage; nothing reaches a network.
const HOME = 'https://nerv-01.example.ts.net';
const OTHER = 'https://nerv-02.example.ts.net';

function make(answers: Record<string, unknown>, protocol = 'https:', page = '/') {
  const data = new Map<string, string>();
  const asked: { url: string; init?: RequestInit }[] = [];
  const navigated: string[] = [];
  const sw = new BaseSwitch({
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push({ url, init });
      const hit = Object.entries(answers).find(([origin]) => url.startsWith(origin));
      if (!hit || hit[1] === 'down') throw new TypeError('fetch failed');
      return new Response(JSON.stringify(hit[1]), { status: 200 });
    }) as typeof fetch,
    storage: () => ({
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    }),
    navigate: (url) => void navigated.push(url),
    page: () => page,
    protocol,
  });
  sw.remember([
    { baseId: 'NERV-01', name: 'Neo Tokyo-3', self: true, dashboard: HOME, token: 'never-kept' },
    { baseId: 'NERV-02', name: 'Tabgha', dashboard: OTHER },
    { baseId: 'NERV-03', dashboard: 'http://nerv-03.example.ts.net' },
    { baseId: 'x', dashboard: OTHER },
  ]);
  return { sw, data, asked, navigated };
}

test('F-163-T01: the cached list keeps ids, names and dashboard origins only', () => {
  const { sw, data } = make({});
  assert.deepEqual(
    sw.known().map((b) => b.baseId),
    ['NERV-01', 'NERV-02', 'NERV-03'],
  );
  assert.ok(!data.get(BASES_KEY)!.includes('never-kept'));
});

test('F-163-T01: own base up: no offer; own base off: says which known base is up and navigates only on the tap', async () => {
  // Own base answers (a relative fetch) -> nothing to offer.
  const up = make({ '/api/alive': { ok: true, base: 'NERV-01' }, [OTHER]: { ok: true, base: 'NERV-02' } });
  assert.equal(await up.sw.offer(), null);

  const off = make({ [OTHER]: { ok: true, base: 'NERV-02' } });
  const offer = await off.sw.offer();
  // F-163-T07 (deliberate change): each base with its colour.
  assert.deepEqual(offer, {
    off: 'NERV-01',
    offAccent: 'orange',
    up: [{ baseId: 'NERV-02', name: 'Tabgha', accent: 'ochre', origin: OTHER }],
  });
  assert.deepEqual(off.navigated, [], 'an offer never switches by itself');
  const ask = off.asked.find((a) => new URL(a.url, HOME).origin === OTHER)!;
  assert.equal(ask.init?.credentials, 'omit', 'no credentials go to another base');
  assert.equal(ask.init?.headers, undefined, 'a simple GET: no preflight');
  assert.ok(!off.asked.some((a) => a.url.startsWith('http://')), 'an http base is not asked from an https page');

  off.sw.go(offer!.up[0]!);
  assert.deepEqual(off.navigated, [OTHER + '/'], 'one navigation to the base origin, no token, no query');
  assert.equal(off.data.get(CHOICE_KEY), 'NERV-02', 'only the base id is remembered');
  assert.equal(off.sw.choice(), 'NERV-02');
});

test('F-163-T01: a base answering as another id, or not answering, is not up', async () => {
  const wrong = make({ [OTHER]: { ok: true, base: 'NERV-09' } });
  assert.equal(await wrong.sw.offer(), null);
  const dead = make({ [OTHER]: 'down' });
  assert.equal(await dead.sw.offer(), null);
});

test('F-163-T01: the remembered choice is offered first; an http base is offered from an http page', async () => {
  const { sw } = make(
    {
      [OTHER]: { ok: true, base: 'NERV-02' },
      'http://nerv-03.example.ts.net': { ok: true, base: 'NERV-03' },
    },
    'http:',
  );
  sw.go({ baseId: 'NERV-03', origin: 'http://nerv-03.example.ts.net' });
  const offer = await sw.offer();
  assert.deepEqual(
    offer?.up.map((u) => u.baseId),
    ['NERV-03', 'NERV-02'],
  );
});

test('F-163-T10: a switch opens the page the owner is on, by its name only: nothing that belongs to this base goes along', () => {
  for (const [page, opened] of [
    ['/', '/'],
    ['/full', '/full'],
    ['/coding', '/coding'],
    ['/coding/', '/coding'],
    ['/workshop', '/workshop'],
    ['/print', '/print'],
    ['/coding/jobs', '/coding/jobs'],
    // This base's job is not on the other one.
    ['/coding/jobs/relay-1', '/coding/jobs'],
    ['/apps/open', '/apps'],
    ['/toString', '/'],
    ['//elsewhere.example/coding', '/'],
    ['/unknown', '/'],
  ]) {
    const { sw, navigated } = make({}, 'https:', page);
    sw.choose('NERV-02');
    assert.deepEqual(navigated, [OTHER + opened], page);
  }
});
