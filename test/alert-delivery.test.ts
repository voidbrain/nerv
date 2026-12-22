// F-122-T04 join: two fake MCP producers (Grover's legacy bare array, from its real contract fixture, and an alerts/1
// envelope) → the real streamable-HTTP MCP client → the poller → a real Store → the inbox, the push fake and the
// Telegram fake. Each raise and each clear reaches each channel once; a silent clear stays in the inbox. Grover's
// fixture: test/fixtures/contracts/grover-alerts.json, copied from Grover 4d36bcf160763bd97235ce69c7725d443d15dea9.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpHttpClient } from '../src/mcp.ts';
import { AlertPoller } from '../src/alert-poller.ts';
import { Store } from '../src/store.ts';
import { TelegramApi, TelegramChannel } from '../src/telegram.ts';
import { fakeBotApi, fakePushService, until, wait } from './fixtures/delivery-fakes.ts';

const GROVER = JSON.parse(readFileSync('test/fixtures/contracts/grover-alerts.json', 'utf8')) as {
  answer: { message: string }[];
};
const TOKEN = '123456:' + 'c'.repeat(35);
/** The fixture's since: the clock starts when Grover raised its alerts. */
const T0 = 1765700000000;

/** A producer's MCP endpoint: one read-only alerts tool answering the current scripted snapshot. */
async function fakeProducer(tool: string) {
  let answer = '[]';
  let calls = 0;
  const body = (req: IncomingMessage) =>
    new Promise<string>((done) => {
      let raw = '';
      req.on('data', (d) => (raw += d)).on('end', () => done(raw));
    });
  const s: Server = createServer((req, res) => {
    void (async () => {
      const m = JSON.parse(await body(req)) as { id?: number; method: string };
      if (m.id === undefined) {
        res.statusCode = 202;
        return res.end();
      }
      const json = (result: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
      };
      if (m.method === 'initialize')
        return json({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: tool } });
      if (m.method === 'tools/list')
        return json({
          tools: [
            {
              name: tool,
              description: 'Open alerts.',
              inputSchema: { type: 'object' },
              annotations: { readOnlyHint: true },
            },
          ],
        });
      calls++;
      return json({ content: [{ type: 'text', text: answer }] });
    })();
  });
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(s.address() as { port: number }).port}/mcp`,
    answer: (text: string) => (answer = text),
    calls: () => calls,
    close: () => new Promise<void>((done) => s.close(() => done())),
  };
}

test('F-122-T04 join: two producers, each raise and clear delivered once per channel; a silent clear stays in the inbox', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nerv-alerts-'));
  const grover = await fakeProducer('grover_alerts');
  const fpv = await fakeProducer('fpv_alerts');
  const push = await fakePushService(201);
  const bot = await fakeBotApi(TOKEN);
  // F-249-T02: warn and cleared alerts are info; this test is about delivery, so it sends every level.
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ notices: { telegramLevel: 'all' } }));
  const store = new Store(join(dir, 'nerv.sqlite'), undefined, { home: dir });
  store.savePushSubscription(push.subscription);
  const channel = new TelegramChannel({
    api: new TelegramApi(TOKEN, bot.base),
    store,
    chatId: 5150,
    statePath: join(dir, 'telegram-state.json'),
    log: () => {},
    pushFallbackMs: 400,
  });
  await channel.start(40);
  const clients = {
    grover: new McpHttpClient({ id: 'grover', url: grover.url }),
    fpv: new McpHttpClient({ id: 'fpv', url: fpv.url }),
  };
  let now = T0;
  const poller = new AlertPoller({
    producers: () => [
      { server: 'grover', tool: 'grover_alerts', pollSeconds: 60 },
      { server: 'fpv', tool: 'fpv_alerts', pollSeconds: 60 },
    ],
    read: async (p) => ({ text: (await clients[p.server as 'grover' | 'fpv'].callTool(p.tool, {})).text }),
    ingest: async (server, read) => store.ingestAlerts(server, read, 'en', new Date(now)),
    now: () => now,
  });
  const poll = async () => {
    await poller.tick();
    now += 60_000;
  };
  const battery = {
    key: 'battery:b-7:storage',
    since: T0,
    level: 'warn',
    message: 'Store battery #7 (charged)',
    announceClear: false,
  };
  const pushed = (text: string) => push.received.filter((p) => JSON.stringify(p).includes(text)).length;
  const telegrams = (text: string) => bot.sent.filter((t) => t.includes(text)).length;
  try {
    grover.answer(JSON.stringify(GROVER.answer));
    fpv.answer(JSON.stringify({ contract: 'alerts/1', producer: 'fpvbuddy', alerts: [battery] }));
    await poll();
    await poll();
    now -= 30_000;
    await poller.tick(); // a second pass inside the interval reads nothing
    now += 30_000;
    assert.equal(grover.calls(), 2);
    assert.equal(fpv.calls(), 2);
    grover.answer('[]');
    fpv.answer(JSON.stringify({ contract: 'alerts/1', producer: 'fpvbuddy', alerts: [] }));
    await poll();
    await poll();
    await poll();

    const inbox = store.inbox() as { kind: string; message: string }[];
    assert.equal(inbox.length, 8, 'four raises, four clears');
    for (const a of GROVER.answer) {
      assert.equal(inbox.filter((d) => d.message === `Grover · grow-1: ${a.message}`).length, 1);
      assert.equal(inbox.filter((d) => d.message.endsWith(`cleared after 3 min: ${a.message}`)).length, 1);
    }
    assert.equal(inbox.filter((d) => d.message === 'FPVBuddy: Store battery #7 (charged)').length, 1);
    assert.equal(inbox.filter((d) => d.kind === 'alert_inbox').length, 1, 'the owner stored the battery');

    await until(() => push.received.length === 7);
    await until(() => bot.sent.length === 7);
    const first = push.received.find((p) => p.notification.title === 'Grover · grow-1')!;
    assert.ok(
      GROVER.answer.some((a) => (first.notification as { body?: string }).body === a.message),
      'the whole message',
    );
    await wait(600);
    for (const a of GROVER.answer) {
      assert.equal(pushed(a.message), 2, 'raise and clear pushed once each');
      assert.equal(telegrams(a.message), 2, 'untapped: Telegram once each, after the deadline');
    }
    assert.equal(pushed('Store battery #7'), 1, 'the raise only');
    assert.equal(telegrams('Store battery #7'), 1, 'the silent clear never reaches Telegram');
    assert.equal(telegrams('⏰'), 0, 'an alert keeps its own text');

    // Check (12): a failing push never slows a read; the last read is recorded either way.
    push.setStatus(500);
    grover.answer(JSON.stringify([{ ...GROVER.answer[0], since: T0 + 1 }]));
    await poll();
    await poll();
    assert.equal(grover.calls(), 7);
    assert.equal(store.alertReads().find((r) => r.instance === 'grover')!.okAt, new Date(now - 60_000).toISOString());
  } finally {
    poller.stop();
    clients.grover.close();
    clients.fpv.close();
    await channel.stop();
    store.close();
    await Promise.all([grover.close(), fpv.close(), push.close(), bot.close()]);
    rmSync(dir, { recursive: true, force: true });
  }
});
