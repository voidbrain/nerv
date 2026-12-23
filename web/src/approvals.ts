import { computed, effect, inject, Service, signal, untracked } from '@angular/core';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';

/** How long the buttons rest after a card went: longer than a double press, so it never decides the card that moved up. */
const SETTLE_MS = 700;

export type Decision = 'approve' | 'reject' | 'edit' | 'use-fix';

/**
 * F-130-T05, F-130-T33: the owner's decision on a card, for Home and Misato's apartment alike: POST /api/approvals/:id,
 * where the service applies its Scrolls, then the feed reads again. One decision at a time, until the list is read again; `note` says how it failed.
 */
@Service()
export class Approvals {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  private readonly lang = inject(Language);
  private readonly deciding = signal(false);
  /** A card went and another may stand in its place. */
  private readonly moved = signal(false);
  readonly busy = computed(() => this.deciding() || this.moved());
  readonly note = signal<{ text: string; bad: boolean } | null>(null);

  constructor() {
    let shown: readonly string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    effect(() => {
      const ids = this.feed.approvals().map((a) => a.id);
      const went = shown.some((id, i) => ids[i] !== id);
      shown = ids;
      if (!went) return;
      untracked(() => this.moved.set(true));
      clearTimeout(timer);
      timer = setTimeout(() => this.moved.set(false), SETTLE_MS);
    });
  }

  async decide(ids: readonly string[], decision: Decision): Promise<void> {
    // The buttons also rest while a card moves; the keys name their card by a first press, so they need not.
    if (this.deciding()) return;
    this.deciding.set(true);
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
      if (results.some((r) => r.decision === 'expired')) this.note.set({ text: t.ndExpired, bad: true });
      const failed = results.find((r) => r.failure || r.error);
      if (failed) {
        const words = failed.failure ? (this.lang.lang() === 'it' && failed.failure.it) || failed.failure.en : null;
        this.note.set({ text: `${t.ndFailed} ${words ? words.reason + ' ' + words.next : failed.error}`, bad: true });
      }
    } catch (e) {
      this.note.set({ text: `${t.ndDecisionFailed} ${(e as Error).message}`, bad: true });
    } finally {
      await this.feed.fresh(['approvals']);
      this.deciding.set(false);
      void this.feed.refresh();
    }
  }
}
