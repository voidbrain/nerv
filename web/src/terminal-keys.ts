import { InjectionToken, inject, signal } from '@angular/core';
import { Session } from './session.ts';

/**
 * F-174-T73: the owner's yes at the Mac for each terminal without the guard, in this tab's memory only. It outlives the
 * Coding page, so going to another page of NERV and back asks nothing (B-646); a reload or a sign-out forgets it.
 */
export class TerminalKeys {
  private readonly kept = signal<Readonly<Record<string, string>>>({});
  readonly all = this.kept.asReadonly();

  constructor(session: { onSignOut(listener: () => void): unknown }) {
    session.onSignOut(() => this.kept.set({}));
  }

  keep(terminal: string, key: string): void {
    this.kept.update((all) => ({ ...all, [terminal]: key }));
  }
}

export const TERMINAL_KEYS = new InjectionToken<TerminalKeys>('nerv.terminal-keys', {
  providedIn: 'root',
  factory: () => new TerminalKeys(inject(Session)),
});
