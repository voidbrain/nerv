// F-165-T01: the public status of outside services, read from their Statuspage JSON with no credentials, a timeout and a
// 10-minute cache; a page that fails or answers garbage reads "unknown", never an error. Recorded fixtures, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NO_STATUS_PAGE, STATUS_PROVIDERS, createStatusReader } from '../src/service-status.ts';

const page = (indicator: string, description: string) =>
  new Response(JSON.stringify({ page: { id: 'x', name: 'Invented' }, status: { indicator, description } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

test('F-165-T01: each provider reads ok, minor, major or unknown from its status page, without credentials', async () => {
  const asked: { url: string; init?: RequestInit }[] = [];
  const answers: Record<string, () => Response | Promise<Response>> = {
    github: () => page('none', 'All Systems Operational'),
    anthropic: () => page('minor', 'Minor Service Outage'),
    openai: () => page('critical', 'Major Service Outage'),
    tailscale: () => new Response('<html>maintenance</html>', { status: 503 }),
    npm: () => Promise.reject(new TypeError('fetch failed')),
  };
  const reader = createStatusReader({
    fetch: (async (url: string, init?: RequestInit) => {
      asked.push({ url, init });
      const p = STATUS_PROVIDERS.find((x) => x.url === url)!;
      return answers[p.id]!();
    }) as typeof fetch,
    now: () => Date.parse('2030-01-15T12:00:00Z'),
  });
  const states = Object.fromEntries((await reader.read()).map((s) => [s.id, [s.state, s.description]]));
  assert.deepEqual(states, {
    github: ['ok', 'All Systems Operational'],
    anthropic: ['minor', 'Minor Service Outage'],
    openai: ['major', 'Major Service Outage'],
    tailscale: ['unknown', null],
    npm: ['unknown', null],
  });
  for (const { url, init } of asked) {
    assert.match(url, /^https:\/\//);
    assert.equal(new Headers(init?.headers).get('authorization'), null, 'no credentials');
    assert.ok(init?.signal, 'every request has a timeout');
  }
});

test('F-165-T01: a read within 10 minutes comes from the cache; after that the pages are asked again', async () => {
  let calls = 0,
    clock = Date.parse('2030-01-15T12:00:00Z');
  const reader = createStatusReader({
    fetch: (async () => {
      calls++;
      return page('none', 'All Systems Operational');
    }) as unknown as typeof fetch,
    now: () => clock,
  });
  const first = await reader.read();
  assert.equal(calls, STATUS_PROVIDERS.length);
  clock += 9 * 60_000;
  assert.deepEqual(await reader.read(), first);
  assert.equal(calls, STATUS_PROVIDERS.length, 'cached');
  clock += 2 * 60_000;
  await reader.read();
  assert.equal(calls, 2 * STATUS_PROVIDERS.length, 'asked again after 10 minutes');
  assert.equal(first[0]!.checked, '2030-01-15T12:00:00.000Z');
});

test('F-165-T02: the summary names the open incident with its https link, and each service links its status page', async () => {
  const summary = (incidents: unknown) =>
    new Response(
      JSON.stringify({
        page: { id: 'x', name: 'Invented' },
        status: { indicator: 'minor', description: 'Partial System Outage' },
        incidents,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  const answers: Record<string, () => Response> = {
    github: () =>
      summary([{ name: 'Invented incident on Actions', status: 'investigating', shortlink: 'https://stspg.io/abc' }]),
    anthropic: () =>
      summary([{ name: 'Invented resolved one', status: 'resolved', shortlink: 'https://stspg.io/old' }]),
    openai: () =>
      summary([{ name: 'Invented incident, odd link', status: 'identified', shortlink: 'javascript:alert(1)' }]),
    tailscale: () => summary([]),
    npm: () => summary('not a list'),
  };
  const reader = createStatusReader({
    fetch: (async (url: string) => answers[STATUS_PROVIDERS.find((x) => x.url === url)!.id]!()) as typeof fetch,
  });
  const read = Object.fromEntries((await reader.read()).map((s) => [s.id, s]));
  assert.deepEqual(read.github!.incident, { title: 'Invented incident on Actions', url: 'https://stspg.io/abc' });
  assert.equal(read.anthropic!.incident, null, 'a resolved incident is not open');
  assert.deepEqual(read.openai!.incident, { title: 'Invented incident, odd link', url: 'https://status.openai.com/' });
  assert.equal(read.tailscale!.incident, null);
  assert.equal(read.npm!.incident, null);
  for (const s of Object.values(read)) assert.match(s.page, /^https:\/\/[^/]+\/$/);
  assert.deepEqual([...NO_STATUS_PAGE], ['Google', 'Alibaba Cloud', 'Hugging Face', 'Telegram']);
});
