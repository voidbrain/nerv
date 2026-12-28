import { Component, input, signal } from '@angular/core';
import type { Language } from './language.ts';
import { RequestError, type Session } from './session.ts';

type Words = ReturnType<Language['t']>;

/** A Close without an answer for this long says so. */
const SLOW_MS = 2000;

/** Why the base did not do what was asked of the terminals. */
export function terminalTrouble(e: unknown, t: Words): string {
  const status = e instanceof RequestError ? e.status : 0;
  // Only the admin token gets a 403 here; the refusal of an action carries the server's own words.
  return status === 0 ? t.tmOffline : status === 403 ? t.tmSignIn : (e as Error).message;
}

/** B-641: ends terminals. One that waits or was refused says so in its own window: the page's note may be out of view. */
export class TerminalClosing {
  readonly says = signal<Readonly<Record<string, string>>>({});
  private readonly session: Session;
  private readonly t: () => Words;
  private readonly closing: Set<string>;

  /** `closing` holds the terminals that are ending, which the page no longer shows. */
  constructor(session: Session, t: () => Words, closing: Set<string>) {
    this.session = session;
    this.t = t;
    this.closing = closing;
  }

  /** False when the base did not end it. */
  async end(id: string): Promise<boolean> {
    this.closing.add(id);
    const say = (words: string) => this.says.update((all) => ({ ...all, [id]: words }));
    say('');
    const slow = setTimeout(() => say(this.t().tmCloseWaits), SLOW_MS);
    try {
      await this.session.request(`terminals/${id}`, { method: 'DELETE' });
    } catch (e) {
      // Gone already is what was asked; anything else leaves the window as it is.
      if (!(e instanceof RequestError && e.status === 404)) {
        this.closing.delete(id);
        say(`${this.t().tmCloseFailed} ${terminalTrouble(e, this.t())}`);
        if (e instanceof RequestError && e.status === 401) this.session.end();
        return false;
      }
    } finally {
      clearTimeout(slow);
    }
    say('');
    return true;
  }
}

@Component({
  selector: 'nerv-close-said',
  template: `<p role="status" data-testid="tm-close-said">{{ words() }}</p>`,
  styles: `
    p {
      margin: 0;
      padding: 8px;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }
    p:empty {
      display: none;
    }
  `,
})
export class CloseSaid {
  readonly words = input<string>();
}
