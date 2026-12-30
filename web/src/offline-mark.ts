import { Component, computed, inject } from '@angular/core';
import { BxAlert } from '@voidbrain/bricks/components';
import { offlineText } from '../../src/offline-views.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** F-254-T02: above every page, while a view is shown from the phone's saved copy: that NERV is away and how old the copy is. */
@Component({
  selector: 'nerv-offline-mark',
  imports: [BxAlert],
  template: `
    @if (text(); as line) {
      <bx-alert tone="warn" announce="polite" data-testid="offline-mark">{{ line }}</bx-alert>
    }
  `,
})
export class OfflineMark {
  private readonly session = inject(Session);
  private readonly lang = inject(Language).lang;
  protected readonly text = computed(() => {
    const saved = this.session.offline();
    return saved ? offlineText(saved.savedAt, Date.now(), this.lang()) : '';
  });
}
