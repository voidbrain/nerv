// F-174-T73: the rules of a terminal without the guard: a plain one, only for a page on this Mac, and after the yes of
// the person at it (src/owner-confirm.ts). The launch buttons' commands are made for the guard.
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { OwnerQuestion } from './owner-confirm.ts';
import { TerminalRefused } from './terminal-refused.ts';

/** Refuses a page that is not on this Mac. */
export function onlyHere(
  here: unknown,
  why = 'A terminal without the guard opens only on the Mac itself, in a page signed in there.',
): asserts here {
  if (!here) throw new TerminalRefused(403, why);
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

/** The page that asks for one: its sign-in, and whether it is still signed in and there. */
export interface AskingPage {
  session: string;
  still(): boolean;
}

/** A question's digits count this long, and no other question has them meanwhile. */
const QUESTION_MS = 30_000;
const MAX_QUESTIONS = 50;
/** After a question that ended without a yes, none is asked for this long. */
const PAUSE_MS = 10_000;

/**
 * One question at a time: the owner never has two dialogs, of which one may not be of their own page. The digits are
 * made here, new for each question, and only the page that asked for them gets them.
 */
export class OwnerAtMac {
  private asking = false;
  private pausedUntil = 0;
  private readonly made = new Map<string, { code: string; about: string; until: number; used?: true }>();
  private readonly confirm: ((question: OwnerQuestion) => Promise<boolean>) | undefined;
  private readonly now: () => number;
  constructor(confirm: ((question: OwnerQuestion) => Promise<boolean>) | undefined, now: () => number) {
    this.confirm = confirm;
    this.now = now;
  }

  /** The way to ask, unless none is asked now. */
  private free(): (question: OwnerQuestion) => Promise<boolean> {
    if (!this.confirm) throw new TerminalRefused(503, 'This base cannot ask the person at it.');
    if (this.asking) throw new TerminalRefused(409, 'The Mac is asking already: answer that question first.');
    if (this.now() < this.pausedUntil)
      throw new TerminalRefused(409, 'The last question was not confirmed. Try again in a few seconds.');
    return this.confirm;
  }

  /** The digits of the question that this page asks next, about opening or showing `target`. */
  question(what: OwnerQuestion['what'], target: string, page: AskingPage): { question: string; code: string } {
    this.free();
    for (const [id, x] of this.made) if (x.until <= this.now()) this.made.delete(id);
    if (this.made.size >= MAX_QUESTIONS) throw new TerminalRefused(409, 'Too many questions. Try again in a minute.');
    const taken = new Set([...this.made.values()].map((x) => x.code));
    let code: string;
    do code = String(randomInt(10_000)).padStart(4, '0');
    while (taken.has(code));
    const question = randomUUID();
    this.made.set(question, { code, about: about(what, target, page), until: this.now() + QUESTION_MS });
    return { question, code };
  }

  /** Returns after the yes of the person at the Mac to this page's own question; `folder` is what the dialog names. */
  async ask(
    question: unknown,
    what: OwnerQuestion['what'],
    target: string,
    folder: string,
    page: AskingPage,
  ): Promise<void> {
    const confirm = this.free();
    const made = typeof question === 'string' ? this.made.get(question) : undefined;
    if (!made || made.used || made.until <= this.now() || made.about !== about(what, target, page))
      throw new TerminalRefused(409, 'This question is over. Ask again.');
    made.used = true;
    this.asking = true;
    let yes = false;
    try {
      yes = await confirm({ folder, code: made.code, what });
    } catch (e) {
      console.error(`The question at the Mac failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.asking = false;
      if (!yes) this.pausedUntil = this.now() + PAUSE_MS;
    }
    if (!yes) throw new TerminalRefused(409, 'It was not confirmed at the Mac, so nothing was done.');
    if (!page.still())
      throw new TerminalRefused(403, 'The page that asked is gone or signed out, so nothing was done.');
  }
}

const about = (what: string, target: string, page: AskingPage): string => JSON.stringify([what, target, page.session]);
