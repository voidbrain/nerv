import type { Lang } from '../../src/lang.ts';
import { computed, Service, signal } from '@angular/core';
import { messages } from './i18n.ts';

export type { Lang };

const KEY = 'nerv.language';

/**
 * F-130-T01: the workspace language, shared by Home and the full dashboard (English default, Italian
 * selectable; the style guide). F-167-T01: the dashboard follows NERV's saved language (its header control saves it).
 */
@Service()
export class Language {
  /**
   * B-601, B-633: no English words before NERV's status answers: the language this device had last, else the one the
   * page came with (its answer's Server-Timing header, src/server.ts).
   */
  readonly lang = signal<Lang>('en');
  readonly t = computed(() => messages[this.lang()]);

  constructor() {
    let kept: string | null = null;
    try {
      kept = localStorage.getItem(KEY);
    } catch {
      /* storage blocked: the page's own */
    }
    const [page] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
    this.set(page?.serverTiming?.find((s) => s.name === 'language')?.description ?? '');
    this.set(kept ?? '');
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
