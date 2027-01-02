import { Component, computed, inject, signal } from '@angular/core';
import { BxButton, BxInput } from '@voidbrain/bricks/components';
import { SETTINGS_WORDS } from '../../src/settings-view.ts';
import { SYNC_THRESHOLD } from '../../src/needs-view.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** How long the control waits for an answer. */
const ANSWER_MS = 20_000;

/**
 * F-110-T08 (owner decision F-110-T07, b): the Sync Ratio threshold in the Settings panel. It shows the value the running
 * gate uses (GET /api/settings/sync-threshold) and saves a new one (PUT): a raise is saved at once, a lowering answers
 * 202 and waits for the owner's card on the page or the phone, so the value shown stays until then.
 */
@Component({
  selector: 'nerv-sync-threshold',
  imports: [BxButton, BxInput],
  template: `
    <section data-testid="st-sync-setting" [attr.aria-label]="w().syncTitle">
      <h3>{{ w().syncTitle }}</h3>
      <p class="meta" data-testid="st-sync">{{ w().sync(sync() ?? SYNC_THRESHOLD) }}</p>
      <p class="actions">
        <bx-input
          type="number"
          size="sm"
          min="0"
          max="100"
          step="1"
          data-testid="st-sync-value"
          [ariaLabel]="w().syncField"
          [(value)]="typed"
          [disabled]="sync() === null || busy()"
        />%
        <bx-button class="nerv-act" type="button" size="sm" data-testid="st-sync-set" [disabled]="sync() === null || busy()" (pressed)="set()">{{ w().syncSet }}</bx-button>
      </p>
      <p role="status" data-testid="st-sync-status" [class]="note()?.tone ?? 'muted'">{{ note()?.text ?? (sync() === null ? w().syncUnread : '') }}</p>
    </section>
  `,
  styles: `
    h3 {
      font-size: 0.85rem;
      margin: 0 0 6px;
    }
    p {
      margin: 4px 0;
    }
    .actions {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .ok {
      color: var(--ok);
    }
    .warn {
      color: var(--warn);
    }
    .danger {
      color: var(--danger);
    }
    .muted,
    .meta {
      color: var(--muted);
    }
    bx-input {
      width: 5em;
    }
  `,
})
export class SyncThresholdSetting {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly w = computed(() => SETTINGS_WORDS[this.language.lang()]);
  protected readonly SYNC_THRESHOLD = SYNC_THRESHOLD;
  /** The threshold in force; null until NERV says. */
  protected readonly sync = signal<number | null>(null);
  protected readonly typed = signal<number | null>(null);
  protected readonly busy = signal(false);
  protected readonly note = signal<{ tone: 'ok' | 'warn' | 'danger'; text: string } | null>(null);

  constructor() {
    void this.read();
  }

  private ask(init?: RequestInit): Promise<unknown> {
    return new Promise((done, failed) => {
      const late = setTimeout(() => failed(new Error(this.w().late)), ANSWER_MS);
      void this.session
        .request('settings/sync-threshold', init)
        .then(done, failed)
        .finally(() => clearTimeout(late));
    });
  }

  private async read(): Promise<void> {
    const v = ((await this.ask().catch(() => null)) as { syncThreshold?: unknown } | null)?.syncThreshold;
    this.sync.set(typeof v === 'number' ? v : null);
    this.typed.set(this.sync());
  }

  protected async set(): Promise<void> {
    const value = this.typed();
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
      this.note.set({ tone: 'danger', text: this.w().syncBad });
      return;
    }
    this.busy.set(true);
    this.note.set(null);
    try {
      const from = this.sync();
      const r = (await this.ask({ method: 'PUT', body: JSON.stringify({ value }) })) as {
        syncThreshold: number;
        pending?: string;
      };
      this.sync.set(r.syncThreshold);
      this.note.set(
        r.pending
          ? { tone: 'warn', text: this.w().syncWaits(from ?? r.syncThreshold, value) }
          : { tone: 'ok', text: this.w().syncSaved(r.syncThreshold) },
      );
    } catch (e) {
      this.note.set({ tone: 'danger', text: (e as Error).message });
    } finally {
      this.busy.set(false);
    }
  }
}
