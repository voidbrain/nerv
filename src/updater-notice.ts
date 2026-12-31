import { existsSync } from 'node:fs';
import { databasePath, readConfig, readTelegramToken } from './config.ts';
import { coordinatorChannelAuthority } from './coordinator-serve.ts';
import type { ManualUpdateResult } from './manual-update.ts';
import { TelegramApi, telegramBase } from './telegram.ts';

const TEXT = {
  stopped: {
    en: (base: string) =>
      `⚠️ NERV is stopped on ${base}: its update did not finish. Reminders, cards and alerts wait until it runs again. On that computer, ~/.nerv/updater.log or the output of nerv update says what to do next.`,
    it: (base: string) =>
      `⚠️ NERV è fermo su ${base}: l’aggiornamento non è finito. Promemoria, schede e avvisi aspettano finché non riparte. Su quel computer, ~/.nerv/updater.log o l’output di nerv update dice cosa fare.`,
  },
  held: {
    en: (base: string) =>
      `⚠️ NERV is off on ${base} and may not start by itself: an earlier update, start or stop of NERV did not finish. Reminders, cards and alerts wait until it runs again. On that computer, ~/.nerv/updater.log says what to do next.`,
    it: (base: string) =>
      `⚠️ NERV è spento su ${base} e non può ripartire da solo: un aggiornamento, un avvio o un arresto precedente non è finito. Promemoria, schede e avvisi aspettano finché non riparte. Su quel computer, ~/.nerv/updater.log dice cosa fare.`,
  },
  unsure: {
    en: (base: string) =>
      `⚠️ NERV may be off on ${base}: its updater was ended, and whether NERV runs could not be checked. Reminders, cards and alerts may wait until it runs again. On that computer, nerv service status says whether it runs, and ~/.nerv/updater.log what to do next.`,
    it: (base: string) =>
      `⚠️ NERV potrebbe essere spento su ${base}: il suo aggiornamento è stato interrotto e non si è potuto controllare se NERV è in esecuzione. Promemoria, schede e avvisi potrebbero aspettare finché non riparte. Su quel computer, nerv service status dice se è in esecuzione e ~/.nerv/updater.log cosa fare.`,
  },
  stopAlive: {
    en: (base: string) =>
      `⚠️ NERV may be off on ${base}: the update's stop did not finish, and one of NERV's own processes is still running. Reminders, cards and alerts may wait until it runs again. On that computer, ~/.nerv/updater.log or the output of nerv update says what to do next.`,
    it: (base: string) =>
      `⚠️ NERV potrebbe essere spento su ${base}: l’arresto per l’aggiornamento non è finito e uno dei processi di NERV è ancora in esecuzione. Promemoria, schede e avvisi potrebbero aspettare finché non riparte. Su quel computer, ~/.nerv/updater.log o l’output di nerv update dice cosa fare.`,
  },
};
/** B-555-T04 (owner 2026-12-22: "y but tell me"): added when this base's right to use the bot has run out. */
const LATE = {
  en: (base: string) =>
    ` ${base} sends this itself, although its right to write here ended while NERV was off: it may no longer be the base in charge.`,
  it: (base: string) =>
    ` Lo scrive ${base} stessa, anche se il suo permesso di scrivere qui è scaduto mentre NERV era fermo: potrebbe non essere più la base principale.`,
};

/**
 * B-555-T02, B-555-T03: the inbox, push and the dashboard need NERV running, so when an update leaves it stopped (or an
 * unfinished stop leaves one of NERV's own processes alive after the service manager let it go) the updater itself
 * writes to the linked Telegram chat. As in the service (F-016-T19), only the active coordinator calls the Bot API, with
 * one exception (B-555-T04): a coordinator whose lease only ran out sends this one text, which says so. It reads and
 * answers nothing. Never fails the update. False only when a text that should go out did not.
 */
export async function noticeStopped(
  home: string,
  result: ManualUpdateResult,
  send?: (chatId: number, text: string) => Promise<unknown>,
): Promise<boolean> {
  const kind = result.stopped ? 'stopped' : result.stopAlive ? 'stopAlive' : undefined;
  return !kind || sendNotice(home, kind, send);
}

/** `held` (B-555-T05): NERV itself was started and may not run. */
export async function sendNotice(
  home: string,
  kind: keyof typeof TEXT,
  send?: (chatId: number, text: string) => Promise<unknown>,
): Promise<boolean> {
  try {
    const config = readConfig(home);
    if (!config.telegram) return true;
    let late = false;
    if (existsSync(databasePath(home))) {
      const authority = coordinatorChannelAuthority({
        home,
        databasePath: databasePath(home),
        baseId: config.base.id,
        root: config.kaji?.root,
      });
      try {
        late = authority.ranOut();
        if (!late && !authority()) return true;
      } finally {
        authority.close();
      }
    }
    const token = readTelegramToken(home);
    if (!send && !token) return true;
    const api = send ?? ((chatId, text) => new TelegramApi(token!, telegramBase()).send(chatId, text));
    const language = config.language === 'it' ? 'it' : 'en';
    const { id } = config.base;
    await api(config.telegram.chatId, TEXT[kind][language](id) + (late ? LATE[language](id) : ''));
    return true;
  } catch {
    /* the update's own result says it too */
    return false;
  }
}
