import { Component, computed, inject } from '@angular/core';
import { BxAlert } from '@voidbrain/bricks/components';
import { waitingText } from '../../src/service-waiting.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** B-436-T06: above every page, while its reads wait for a place in the service's full queue: what waits, in plain words. */
@Component({
  selector: 'nerv-service-waiting',
  imports: [BxAlert],
  template: `
    @if (waiting()) {
      <bx-alert tone="warn" announce="polite" data-testid="service-waiting">{{ text() }}</bx-alert>
    }
  `,
})
export class ServiceWaiting {
  private readonly session = inject(Session);
  // F-267-T03: during NERV's own update the update banner says why, so never two lines.
  protected readonly waiting = computed(() => this.session.waiting() && this.session.updating() !== 'off');
  private readonly lang = inject(Language).lang;
  protected readonly text = computed(() => waitingText(this.lang()));
}
