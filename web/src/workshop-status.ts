import { Service, signal } from '@angular/core';
import type { IndexStale } from '../../src/live-index-cache.ts';

/**
 * F-169-T10 (owner 2026-12-05: "Refresh can go in the header"): what the Workshop card knows about its snapshot (the
 * age, the index screen) and its Refresh, shown on the Workshop page's header line. The card fills it on the Workshop
 * page only; the screen is null until the index answered.
 */
@Service()
export class WorkshopStatus {
  readonly age = signal<number | null>(null);
  readonly screen = signal<string | null>(null);
  /** F-196-T03: a refresh is reading while the page shows data: the header's spinner. */
  readonly refreshing = signal(false);
  /** B-609: Refresh was pressed while a read ran: one more follows it, and the button shows that it was taken. */
  readonly again = signal(false);
  /** F-196-T02: the oldest answer the page shows from the service's last good copy; null while the index is fresh. */
  readonly stale = signal<IndexStale | null>(null);
  refresh: () => void = () => undefined;
}
