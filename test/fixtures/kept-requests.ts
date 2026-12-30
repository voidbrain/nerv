import type { TestContext } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoreApi } from '../../src/runtime.ts';
import { MISATO_SOURCE, Store } from '../../src/store.ts';
import { TelegramApi, TelegramChannel, type OneChannel } from '../../src/telegram.ts';

/** The words of an invented picture: a test looks for them wherever something leaves. */
export const CODE = 'ZAFFERANO-42';
/** The words of a request about no picture, which go as always. */
export const OTHER = 'PAROLE-7';

export function keptStore(t: TestContext) {
  const home = mkdtempSync(join(tmpdir(), 'nerv-kept-'));
  const store = new Store(join(home, 'nerv.sqlite'), undefined, { home });
  t.after(() => {
    store.close();
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  return { store, home };
}

/** A request with `word` in its title, its question and its answer; `kept`: it knows a picture. */
export function asked(store: Store, word: string, kept: boolean, conversation = 'dashboard:a') {
  const id = store.ledger.openSortie(MISATO_SOURCE, `Domanda su ${word}`, 'trusted');
  store.ledger.note(id, 'misato.request', {
    ...{ text: `Che cosa dice ${word}?`, conversation },
    ...(kept ? { route: 'local', kept: 'picture', picture: { id: 'p-1' } } : {}),
  });
  return id;
}

/** A mail with `word` in it that waits for the owner on a card. */
export const waitingCard = (store: Store, sortie: string, word: string) =>
  store.runAction(sortie, {
    ...{ tool: 'gmail.send', stage: 'production', alwaysAsk: true, askReason: `Perché dice ${word}` },
    args: { to: 'someone@example.test', subject: word, body: `Dice ${word}.` },
  }).approvalId!;

/** Telegram with a stand-in for the Bot API: `said` is every text and toast that would leave. */
export function telegram(t: TestContext, store: Store, home: string, more: object = {}, oneChannel?: OneChannel) {
  const said: string[] = [];
  const buttons: string[] = [];
  const api = new TelegramApi('123456:stand-in', 'http://127.0.0.1:9');
  api.call = async <T>(method: string, body: object) => {
    const { text, reply_markup } = body as { text?: string; reply_markup?: object };
    if (method !== 'getUpdates' && text) said.push(text);
    if (reply_markup) buttons.push(JSON.stringify(reply_markup));
    return (method === 'getUpdates' ? [] : { message_id: said.length }) as T;
  };
  let resumed: ((reply: object) => void) | undefined;
  const channel = new TelegramChannel({
    ...{ api, chatId: 42, statePath: join(home, 'telegram.json'), log: () => {} },
    store: Object.assign(Object.create(store) as object, {
      onResumed: (listener: (reply: object) => void) => (resumed = listener),
      ...more,
    }) as unknown as StoreApi,
    ...(oneChannel ? { oneChannel } : {}),
  });
  t.after(() => channel.stop());
  const inside = channel as unknown as { handle(u: object): Promise<void>; queue: Promise<void> };
  const from = { chat: { id: 42, type: 'private' }, from: { id: 42 } };
  return {
    ...{ channel, said, buttons },
    write: (text: string) =>
      inside.handle({ update_id: 1, message: { ...from, date: Math.floor(Date.now() / 1000), text } }),
    tap: (data: string) =>
      inside.handle({ update_id: 1, callback_query: { id: 'q', data, from: from.from, message: { message_id: 1, ...from } } }),
    followUp: async (reply: object) => {
      resumed!({ steps: [], waiting: [], ...reply });
      await inside.queue;
    },
  };
}
