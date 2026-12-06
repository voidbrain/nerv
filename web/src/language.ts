import { computed, Service, signal } from '@angular/core';
import { messages } from './i18n.ts';

export type Lang = 'it' | 'en';

/**
 * F-130-T01: the workspace language, shared by the simple page and the full dashboard (English default, Italian
 * selectable; the style guide). F-167-T01: the dashboard follows NERV's saved language (its header control saves it).
 */
@Service()
export class Language {
  readonly lang = signal<Lang>('en');
  readonly t = computed(() => messages[this.lang()]);

  set(value: string): void {
    if (value !== 'it' && value !== 'en') return;
    this.lang.set(value);
    if (typeof document !== 'undefined') document.documentElement.lang = value;
  }
}
