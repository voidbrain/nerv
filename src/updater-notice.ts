import { existsSync } from 'node:fs';
import { databasePath, readConfig, readTelegramToken } from './config.ts';
import { coordinatorChannelAuthority } from './coordinator-serve.ts';
import type { ManualUpdateResult } from './manual-update.ts';
import { TelegramApi, telegramBase } from './telegram.ts';

const TEXT = {
  en: (base: string) =>
    `⚠️ NERV is stopped on ${base}: its update did not finish. Reminders, cards and alerts wait until it runs again. On that computer, ~/.nerv/updater.log or the output of nerv update says what to do next.`,
  it: (base: string) =>
    `⚠️ NERV è fermo su ${base}: l’aggiornamento non è finito. Promemoria, schede e avvisi aspettano finché non riparte. Su quel computer, ~/.nerv/updater.log o l’output di nerv update dice cosa fare.`,
};

/**
 * B-555-T02: the inbox, push and the dashboard need NERV running, so when an update leaves it stopped the updater itself
 * writes to the linked Telegram chat. As in the service (F-016-T19), only the active coordinator calls the Bot API.
 * Never fails the update.
 */
export async function noticeStopped(
  home: string,
  result: ManualUpdateResult,
  send?: (chatId: number, text: string) => Promise<unknown>,
): Promise<void> {
  if (!result.stopped) return;
  try {
    const config = readConfig(home);
    if (!config.telegram) return;
    if (existsSync(databasePath(home))) {
      const authority = coordinatorChannelAuthority({
        home,
        databasePath: databasePath(home),
        baseId: config.base.id,
        root: config.kaji?.root,
      });
      try {
        if (!authority()) return;
      } finally {
        authority.close();
      }
    }
    const token = readTelegramToken(home);
    if (!send && !token) return;
    const api = send ?? ((chatId, text) => new TelegramApi(token!, telegramBase()).send(chatId, text));
    await api(config.telegram.chatId, TEXT[config.language === 'it' ? 'it' : 'en'](config.base.id));
  } catch {
    /* the update's own result says it too */
  }
}
