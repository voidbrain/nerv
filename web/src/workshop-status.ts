import { Service, signal } from '@angular/core';

/**
 * F-169-T10 (owner 2026-12-05: "Refresh can go in the header"): what the Workshop card knows about its snapshot (the
 * age, the index screen, whether a read is running) and its Refresh, shown on the Workshop page's header line. The
 * card fills it on the Workshop page only; the screen is null until the index answered.
 */
@Service()
export class WorkshopStatus {
  readonly age = signal<number | null>(null);
  readonly screen = signal<string | null>(null);
  readonly busy = signal(false);
  refresh: () => void = () => undefined;
}
