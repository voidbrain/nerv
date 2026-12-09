// B-164-T01: a canary value for each secret, the main failure paths driven with errors that echo the request, and
// no canary in what the service would log (the thrown error, inspected as console.error prints it, and the console)
// or keep (a returned failure reason, which reaches the inbox).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { createECDH, randomBytes } from 'node:crypto';
import { TelegramApi } from '../src/telegram.ts';
import { completeAnthropicCompatible, completeOpenAICompatible } from '../src/engine-provider.ts';
import { generateVapidKeys, sendWebPush } from '../src/push.ts';
import { GmailClient } from '../src/gmail.ts';

const CANARY = 'canary-b164-0f9e8d7c6b5a';
const headersOf = (init?: RequestInit) => JSON.stringify(init?.headers ?? {});

/** A network failure whose message names the request URL, as node-fetch and a URL parse error do. */
const throwingFetch = (async (input: string | URL | Request) => {
  throw new TypeError(`request to ${String(input instanceof Request ? input.url : input)} failed, reason: ECONNRESET`);
}) as typeof fetch;

/** A server or proxy that answers 401 and echoes the whole request (URL and headers) in its error body. */
const echoingFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const echo = `echo ${String(input instanceof Request ? input.url : input)} ${headersOf(init)}`;
  return new Response(JSON.stringify({ ok: false, description: echo, error: echo, reason: echo }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });
}) as typeof fetch;

const FAILURES = [
  ['a network error', throwingFetch],
  ['an echoing server', echoingFetch],
] as const;

/** Runs a failure path with the console captured; returns everything the service could write down. */
async function written(run: () => Promise<unknown>): Promise<string> {
  const lines: string[] = [];
  const saved = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...args: unknown[]) => void lines.push(inspect(args, { depth: 6 }));
  try {
    const result = await run();
    lines.push(inspect(result, { depth: 6 }));
  } catch (e) {
    lines.push(inspect(e, { depth: 6 }), e instanceof Error ? e.message : String(e));
  } finally {
    Object.assign(console, saved);
  }
  return lines.join('\n');
}

async function withGlobalFetch<T>(fake: typeof fetch, run: () => Promise<T>): Promise<T> {
  const saved = globalThis.fetch;
  globalThis.fetch = fake;
  try {
    return await run();
  } finally {
    globalThis.fetch = saved;
  }
}

for (const [how, fake] of FAILURES) {
  test(`B-164-T01: the Telegram token never reaches the log on ${how}`, async () => {
    const api = new TelegramApi(`123456:${CANARY}`, 'https://telegram.invalid');
    const out = await withGlobalFetch(fake, () => written(() => api.send(42, 'Invented message')));
    assert.ok(out.length > 0);
    assert.ok(!out.includes(CANARY), `Telegram leaked the token:\n${out}`);
  });

  test(`B-164-T01: a cloud route key (OpenAI-compatible) never reaches the log on ${how}`, async () => {
    const out = await written(() =>
      completeOpenAICompatible(
        { prompt: 'Invented question', privacy: 'any' },
        { baseUrl: 'https://cloud.invalid/v1', model: 'invented-model', apiKey: CANARY },
        { timeoutMs: 5000, fetch: fake, route: 'cloud', routeLabel: 'Cloud route' },
      ),
    );
    assert.ok(!out.includes(CANARY), `the OpenAI-compatible route leaked its key:\n${out}`);
  });

  test(`B-164-T01: the Anthropic cloud key never reaches the log on ${how}`, async () => {
    const out = await withGlobalFetch(fake, () =>
      written(() =>
        completeAnthropicCompatible(
          { prompt: 'Invented question', privacy: 'any' },
          { model: 'invented-model', baseUrl: 'https://cloud.invalid' },
          CANARY,
          { timeoutMs: 5000 },
        ),
      ),
    );
    assert.ok(!out.includes(CANARY), `the Anthropic route leaked its key:\n${out}`);
  });

  test(`B-164-T01: the Web Push private key never reaches the log or the inbox on ${how}`, async () => {
    const client = createECDH('prime256v1');
    client.generateKeys();
    const vapid = generateVapidKeys();
    const sub = {
      endpoint: 'https://push.invalid/sub-invented',
      p256dh: client.getPublicKey().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
      created: '2030-01-01T00:00:00.000Z',
    };
    const out = await written(() => sendWebPush(sub, { title: 'Invented' }, vapid, fake));
    assert.ok(!out.includes(vapid.privateKey), `Web Push leaked the private key:\n${out}`);
  });

  test(`B-164-T01: the Gmail access token never reaches the log on ${how}`, async () => {
    const gmail = new GmailClient({ accessToken: CANARY, baseUrl: 'https://gmail.invalid', fetchFn: fake });
    const out = await written(() => gmail.search('from:invented@example.com'));
    assert.ok(!out.includes(CANARY), `Gmail leaked the access token:\n${out}`);
  });
}
