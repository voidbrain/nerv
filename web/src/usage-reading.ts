import { Injectable, signal } from '@angular/core';
import type { UsageView } from '../../src/usage-allowance.ts';

/** The providers' use as the header read it last (usage-rings.ts), for the other parts of the page: one reading for all. */
@Injectable({ providedIn: 'root' })
export class UsageReading {
  readonly view = signal<UsageView | null>(null);
}
