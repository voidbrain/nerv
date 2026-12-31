// B-442-T01: an update refused on a base that is not the main one reaches the owner with the next daily digest, with its
// reason, through the main base. The whole way in one test: the updater's result file, that base's inbox, its digest,
// the relay and the main base's Telegram. Invented data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { databasePath } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { TelegramApi, TelegramChannel, type OneChannel } from '../src/telegram.ts';
import { reportUpdaterResult, writeUpdaterResult } from '../src/updater-result.ts';
import { fakeBotApi, until } from './fixtures/delivery-fakes.ts';

const TOKEN = '123456:' + 'e'.repeat(35);

test('B-442-T01: a refused update on another base is told by the main one within a day, with its reason', async (t) => {
  const base = async (id: string, oneChannel?: Partial<OneChannel>) => {
    const home = mkdtempSync(join(tmpdir(), 'nerv-refused-'));
    writeFileSync(
      join(home, 'config.json'),
      JSON.stringify({
        port: 4317,
        language: 'en',
        timeZone: 'UTC',
        models: {},
        base: { id, name: id },
        brief: { at: '08:00' },
      }),
    );
    const bot = await fakeBotApi(TOKEN);
    const store = new Store(databasePath(home), undefined, { home });
    const channel = new TelegramChannel({
      api: new TelegramApi(TOKEN, bot.base),
      store,
      chatId: 5150,
      statePath: join(home, 'telegram-state.json'),
      log: () => {},
      ...(oneChannel ? { oneChannel: oneChannel as OneChannel } : {}),
    });
    await channel.start(40);
    t.after(async () => {
      await channel.stop();
      store.close();
      await bot.close();
      rmSync(home, { recursive: true, force: true });
    });
    return { home, bot, store, channel };
  };
  const main = await base('NERV-01');
  const other = await base('NERV-02', {
    destination: async () => 'NERV-01',
    quiet: async () => true,
    relay: (text, cards) => main.channel.relayed('NERV-02', 'Kitchen', { text, cards }),
  });

  other.store.tick(new Date('2030-03-01T09:00:00Z'));
  const refusedAt = new Date('2030-03-01T18:32:00Z');
  writeUpdaterResult(other.home, {
    outcome: 'refused',
    channel: 'main',
    revision: 'b'.repeat(40),
    reasons: ['The definition must exactly match this profile.'],
    recovery: [],
  });
  const notify = (message: string, level: 'important' | 'info' | 'debug' | 'urgent') =>
    void other.store.addBrief(message, refusedAt, undefined, { level });
  assert.ok(await reportUpdaterResult(other.home, notify, 'en', 'UTC', refusedAt));
  other.store.tick(new Date('2030-03-02T08:00:00Z'));

  await until(() => main.bot.sent.length > 0);
  assert.match(main.bot.sent[0]!, /Kitchen/);
  assert.match(main.bot.sent[0]!, /Update bbbbbbb refused: The definition must exactly match this profile\./);
  assert.equal(other.bot.sent.length, 0, 'the other base does not write to the owner itself');
});
