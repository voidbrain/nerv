import { Component, computed, inject, signal } from '@angular/core';
import { Language, type Lang } from './language.ts';
import { RequestError, Session } from './session.ts';
import { ThemeService } from './theme.ts';
import { Panel } from './ui.ts';

/**
 * F-162-T02: Settings panel for the service's configured default language (`it` or `en`).
 * Reads GET /api/settings/language and saves through PUT /api/settings/language (config.json),
 * updating the active workspace language immediately and surviving reloads.
 */
@Component({
  selector: 'nerv-language-panel',
  imports: [Panel],
  template: `
    @if (available()) {
      <nerv-panel [heading]="eva() ? t().langTitleEva : t().langTitle" headingId="dash-language">
        <span panel-meta class="meta">
          @if (statusText(); as st) {
            <span role="status">{{ st }}</span>
          }
        </span>
        <p class="meta">{{ t().langHint }}</p>
        @if (problem(); as err) {
          <p role="alert" class="warn">{{ t().langFailed }} {{ err }}</p>
        }
        @if (loaded()) {
          <fieldset class="choices" [disabled]="busy()">
            <legend class="sr-only">{{ t().langLegend }}</legend>
            <label class="choice" [class.selected]="configured() === 'it'">
              <input
                type="radio"
                name="nerv-service-language"
                value="it"
                [checked]="configured() === 'it'"
                (change)="choose('it')"
              />
              <span>Italiano (it)</span>
            </label>
            <label class="choice" [class.selected]="configured() === 'en'">
              <input
                type="radio"
                name="nerv-service-language"
                value="en"
                [checked]="configured() === 'en'"
                (change)="choose('en')"
              />
              <span>English (en)</span>
            </label>
          </fieldset>
        } @else {
          <p class="meta">{{ t().langLoading }}</p>
        }
      </nerv-panel>
    }
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .meta {
      margin: 0 0 8px;
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      margin: 0 0 8px;
      font-size: 13px;
      color: var(--warn);
      overflow-wrap: anywhere;
    }
    .choices {
      margin: 0;
      padding: 0;
      border: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      min-width: 0;
    }
    .choice {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      margin: 0;
      padding: 8px 12px;
      border: 1px solid var(--border);
      border-radius: 6px;
      background: var(--panel2);
      color: var(--text);
      font-size: 14px;
      cursor: pointer;
    }
    .choice.selected {
      border-color: var(--accent);
      font-weight: 600;
    }
    input[type='radio'] {
      width: 18px;
      height: 18px;
      margin: 0;
      accent-color: var(--accent);
    }
    input[type='radio']:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `,
})
export class LanguagePanel {
  private readonly session = inject(Session);
  private readonly theme = inject(ThemeService);
  private readonly lang = inject(Language);
  protected readonly t = this.lang.t;
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');

  protected readonly available = signal(true);
  protected readonly loaded = signal(false);
  protected readonly configured = signal<Lang>('en');
  protected readonly busy = signal(false);
  protected readonly saved = signal(false);
  protected readonly problem = signal('');

  protected readonly statusText = computed(() => {
    const t = this.t();
    if (this.busy()) return t.langSaving;
    if (this.saved()) return t.langSaved;
    return '';
  });

  constructor() {
    void this.load();
  }

  protected async choose(next: Lang): Promise<void> {
    if (this.busy() || next === this.configured()) return;
    this.busy.set(true);
    this.problem.set('');
    this.saved.set(false);
    try {
      const res = (await this.session.request('settings/language', {
        method: 'PUT',
        body: JSON.stringify({ language: next }),
      })) as { language: Lang };
      this.configured.set(res.language);
      this.lang.set(res.language);
      this.saved.set(true);
    } catch (e) {
      this.problem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.busy.set(false);
    }
  }

  private async load(): Promise<void> {
    try {
      const res = (await this.session.request('settings/language')) as { language: Lang };
      this.configured.set(res.language);
      this.available.set(true);
      this.loaded.set(true);
    } catch (e) {
      if (e instanceof RequestError && e.status === 503) {
        this.available.set(false);
      } else {
        this.problem.set(e instanceof Error ? e.message : 'Request failed');
        this.loaded.set(true);
      }
    }
  }
}
