import { Service, inject, signal } from '@angular/core';
import type { WorkshopViews } from '../../src/order-draft.ts';
import { Session } from './session.ts';

/**
 * F-166-T33: the Workshop's view settings (Show done, the folded tail), saved on the service and shared by every view
 * that reads them, so Show done switched in one view is switched in all.
 */
@Service()
export class WorkshopViewsStore {
  private readonly session = inject(Session);
  readonly views = signal<WorkshopViews>({ showDone: false, expanded: false });
  /** B-258: changes made while the first read is on its way; they stay on top of what it answers. */
  private changes: Partial<WorkshopViews> = {};

  async read(): Promise<void> {
    try {
      const read = (await this.session.request('live-index/views')) as WorkshopViews;
      this.views.set({ ...read, ...this.changes });
    } catch {
      /* Defaults stay: done hidden, tail folded. */
    }
  }

  async set(change: Partial<WorkshopViews>): Promise<void> {
    this.changes = { ...this.changes, ...change };
    this.views.update((v) => ({ ...v, ...change }));
    try {
      await this.session.request('live-index/views', { method: 'PUT', body: JSON.stringify(change) });
    } catch {
      /* Kept for this page; the next read shows what the service holds. */
    }
  }
}
