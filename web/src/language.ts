import { computed, Service, signal } from '@angular/core';
import { messages } from './i18n.ts';

export type Lang = 'it' | 'en';

const KEY = 'nerv.language';

/**
 * F-130-T01: the workspace language, shared by the simple page and the full dashboard (English default, Italian
 * selectable; the style guide). F-167-T01: the dashboard follows NERV's saved language (its header control saves it).
 */
@Service()
export class Language {
  /** B-601: the language this device had last, so that a page opened again shows no English words before NERV answers. */
  readonly lang = signal<Lang>('en');
  readonly t = computed(() => messages[this.lang()]);

  constructor() {
    try {
      this.set(localStorage.getItem(KEY) ?? '');
    } catch {
      /* storage blocked: English until NERV answers */
    }
  }

  set(value: string): void {
    if (value !== 'it' && value !== 'en') return;
    this.lang.set(value);
    if (typeof document !== 'undefined') document.documentElement.lang = value;
    try {
      localStorage.setItem(KEY, value);
    } catch {
      /* storage blocked: not remembered */
    }
  }
}
