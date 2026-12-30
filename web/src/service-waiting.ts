import { Component, computed, inject } from '@angular/core';
import { BxAlert } from '@voidbrain/bricks/components';
import { resentText, waitingText } from '../../src/service-waiting.ts';
import { BROWSER_WORDS } from './browser-sign-in-words.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** B-436-T06: above every page, while its reads wait for a place in the service's full queue: what waits, in plain words. B-607-T02: also that a change was sent again. F-130-T59: also what a sign-in left to say. */
@Component({
  selector: 'nerv-service-waiting',
  imports: [BxAlert],
  template: `
    @if (waiting()) {
      <bx-alert tone="warn" announce="polite" data-testid="service-waiting">{{ text() }}</bx-alert>
    }
    @if (resent()) {
      <bx-alert tone="warn" announce="polite" data-testid="change-resent">{{ resentText() }}</bx-alert>
    }
    @if (signIn()) {
      <bx-alert tone="warn" announce="polite" data-testid="sign-in-note">{{ signIn() }}</bx-alert>
    }
  `,
})
export class ServiceWaiting {
  private readonly session = inject(Session);
  // F-267-T03: during NERV's own update the update banner says why, so never two lines.
  protected readonly waiting = computed(() => this.session.waiting() && this.session.updating() !== 'off');
  private readonly lang = inject(Language).lang;
  protected readonly text = computed(() => waitingText(this.lang()));
  protected readonly resent = this.session.resent;
  protected readonly signIn = computed(() => {
    const words = BROWSER_WORDS[this.lang()];
    if (this.session.notRemembered()) return words.notRemembered;
    return this.session.token() && this.session.startFailure() === 'code' ? words.codeUsed : '';
  });
  protected readonly resentText = computed(() => resentText(this.lang()));
}
