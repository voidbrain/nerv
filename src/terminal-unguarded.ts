// F-174-T73: the rules of a terminal without the guard: a plain one, only for a page on this Mac, and after the yes of
// the person at it (src/owner-confirm.ts). The launch buttons' commands are made for the guard.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { OwnerQuestion } from './owner-confirm.ts';
import { TerminalRefused } from './terminal-refused.ts';

/** Refuses a page that is not on this Mac. */
export function onlyHere(here: boolean): void {
  if (!here)
    throw new TerminalRefused(
      403,
      'A terminal without the guard opens only on the Mac itself, in a page signed in there.',
    );
}

/** Whether an opening asks for no guard; refused when it asks for anything beside a plain terminal here. */
export function asksUnguarded(input: Record<string, unknown>, here: boolean): boolean {
  if (!('unguarded' in input)) return false;
  if (input.unguarded !== true || ['agent', 'host', 'within'].some((k) => k in input))
    throw new TerminalRefused(400, 'Only a plain terminal in a listed folder opens without the guard.');
  onlyHere(here);
  return true;
}

/** What a page shows after the owner's yes at the Mac. */
export const newKey = (): string => randomBytes(32).toString('base64url');
const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/** Refuses a page that has not the key of the terminal it wants to show. */
export function mayShow(here: boolean, key: string | undefined, sent: unknown): void {
  onlyHere(here);
  if (!key || typeof sent !== 'string' || !timingSafeEqual(digest(sent), digest(key)))
    throw new TerminalRefused(409, 'Confirm at the Mac that this page may show the terminal without the guard.');
}

/** One question at a time: the owner never has two dialogs, of which one may not be of their own page. */
export class OwnerAtMac {
  private asking = false;
  private readonly confirm: ((question: OwnerQuestion) => Promise<boolean>) | undefined;
  constructor(confirm: ((question: OwnerQuestion) => Promise<boolean>) | undefined) {
    this.confirm = confirm;
  }
  async ask(folder: string, code: unknown, what: OwnerQuestion['what']): Promise<void> {
    const { confirm } = this;
    if (!confirm) throw new TerminalRefused(503, 'This base cannot ask the person at it.');
    if (typeof code !== 'string' || !/^\d{4}$/.test(code))
      throw new TerminalRefused(400, 'Send a code of four digits.');
    if (this.asking) throw new TerminalRefused(409, 'The Mac is asking already: answer that question first.');
    this.asking = true;
    try {
      if (await confirm({ folder, code, what })) return;
    } catch (e) {
      console.error(`The question at the Mac failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.asking = false;
    }
    throw new TerminalRefused(409, 'It was not confirmed at the Mac, so nothing opened.');
  }
}
