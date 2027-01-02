import { Component, inject, linkedSignal, signal } from '@angular/core';
import { BxSelect, type SelectOption } from '@voidbrain/bricks/components';
import { Language, type Lang } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { Session } from './session.ts';

/**
 * F-167-T01 (owner 2026-12-02, one language control in the header): NERV's saved language (config.json: chat, brief,
 * dashboard) as the header's language select. A choice is saved through PUT /api/settings/language and the page
 * switches to what was saved; the page otherwise follows the saved language (the shell reads it from the status).
 * Signed out, it switches the sign-in page only.
 */
@Component({
  selector: 'nerv-language-control',
  imports: [BxSelect],
  template: `
    <!-- Label beside the select, the hint as its tooltip: Bricks' bx-form-field only stacks them, too tall for a header. -->
    <label [title]="t().langHint"
      >Lingua / Language
      <bx-select size="sm" [options]="options" [value]="shown()" [disabled]="busy()" (valueChange)="choose($event)" />
    </label>
    <span class="bx-sr-only" role="status">{{ busy() ? t().langSaving : saved() ? t().langSaved : '' }}</span>
    @if (problem(); as err) {
      <span class="warn" role="alert">{{ t().langFailed }} {{ err }}</span>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    /* The header's picker look (the shell's labels). */
    label {
      margin: 0;
      font-size: 12px;
      display: flex;
      gap: 4px;
      align-items: center;
      color: var(--text);
    }
    .warn {
      flex-basis: 100%;
      font-size: 12px;
      color: var(--warn);
      overflow-wrap: anywhere;
    }
  `,
})
export class LanguageControl {
  private readonly session = inject(Session);
  private readonly feed = inject(LiveFeed);
  protected readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly problem = signal('');
  protected readonly options: SelectOption[] = [
    { value: 'it', label: 'Italiano' },
    { value: 'en', label: 'English' },
  ];
  /** What the select shows: the page's language, until a choice is refused. */
  protected readonly shown = linkedSignal<string>(() => this.lang.lang());

  protected async choose(value: string): Promise<void> {
    const next = value as Lang;
    this.shown.set(next);
    // Signed out there is nothing to save to: the sign-in box takes the chosen language, and the saved one after it.
    if (!this.session.token()) {
      this.lang.set(next);
      return;
    }
    this.busy.set(true);
    this.saved.set(false);
    this.problem.set('');
    try {
      const res = (await this.session.request('settings/language', {
        method: 'PUT',
        body: JSON.stringify({ language: next }),
      })) as { language: Lang };
      this.lang.set(res.language);
      this.saved.set(true);
      // A status asked before the choice may still answer with the old language: the one read after it is the last word.
      void this.feed.refresh(['doctor']);
    } catch (e) {
      // Not saved: the select goes back to the language the page follows.
      this.shown.set(this.lang.lang());
      this.problem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.busy.set(false);
    }
  }
}
