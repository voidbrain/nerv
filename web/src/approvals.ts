import { inject, Service, signal } from '@angular/core';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';

export type Decision = 'approve' | 'reject' | 'edit' | 'use-fix';

/**
 * F-130-T05, F-130-T33: the owner's decision on a card, for Home and Misato's apartment alike: POST /api/approvals/:id,
 * where the service applies its Scrolls, then the feed reads again. One decision at a time; `note` says how it failed.
 */
@Service()
export class Approvals {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  readonly busy = signal(false);
  readonly note = signal<{ text: string; bad: boolean } | null>(null);

  async decide(ids: readonly string[], decision: Decision): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.note.set(null);
    const t = this.lang.t();
    const body = decision === 'use-fix' ? { decision: 'approve', useSuggestedFix: true } : { decision };
    try {
      const results = (await Promise.all(
        ids.map((id) => this.session.request('approvals/' + id, { method: 'POST', body: JSON.stringify(body) })),
      )) as {
        decision?: string;
        error?: string;
        failure?: { en: { reason: string; next: string }; it?: { reason: string; next: string } };
      }[];
      const failed = results.find((r) => r.failure || r.error);
      if (failed) {
        const words = failed.failure ? (this.lang.lang() === 'it' && failed.failure.it) || failed.failure.en : null;
        this.note.set({ text: `${t.ndFailed} ${words ? words.reason + ' ' + words.next : failed.error}`, bad: true });
      }
    } catch (e) {
      this.note.set({ text: `${t.ndDecisionFailed} ${(e as Error).message}`, bad: true });
    } finally {
      this.busy.set(false);
      void this.feed.refresh();
    }
  }
}
