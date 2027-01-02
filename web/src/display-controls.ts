import { Component, computed, inject, input } from '@angular/core';
import { BxSelect, type SelectOption } from '@voidbrain/bricks/components';
import { ACCENTS, type Accent, type Theme, type ThemeSetting } from '../../src/dashboard-theme.ts';
import { Language } from './language.ts';
import { LanguageControl } from './language-control.ts';
import { ThemeService } from './theme.ts';

const ACCENT_KEY = {
  orange: 'accentOrange',
  blue: 'accentBlue',
  green: 'accentGreen',
  violet: 'accentViolet',
  ochre: 'accentOchre',
  mono: 'accentMono',
} as const;

/** F-130-T33: the language, theme, mode and colour pickers of a page's header, for Home and the Dashboard's shell. */
@Component({
  selector: 'nerv-display-controls',
  imports: [BxSelect, LanguageControl],
  template: `
    @if (language()) {
      <nerv-language-control />
    }
    <label
      >{{ t().themeLabel }}
      <bx-select size="sm" [options]="themes()" [value]="theme.choice().theme" (valueChange)="setTheme($event)" />
    </label>
    <label
      >{{ t().modeLabel }}
      <bx-select size="sm" [options]="modes()" [value]="theme.choice().mode" (valueChange)="setMode($event)" />
    </label>
    <label
      >{{ t().colourLabel }}
      <bx-select size="sm" [options]="colours()" [value]="theme.choice().accent" (valueChange)="setAccent($event)" />
    </label>
    @if (theme.choice().theme === 'eva') {
      <button
        type="button"
        class="chrome-btn"
        data-testid="dash-crt"
        [attr.aria-pressed]="theme.crt()"
        [title]="t().crtWhat"
        (click)="theme.setCrt(!theme.crt())"
      >
        CRT
      </button>
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    label {
      margin: 0;
      font-size: 12px;
      display: flex;
      gap: 4px;
      align-items: center;
      color: var(--text);
    }
    button {
      min-height: 24px;
      padding: 2px 8px;
      border: 1px solid currentColor;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      font: inherit;
      font-size: 12px;
      cursor: pointer;
    }
    button[aria-pressed='true'] {
      background: var(--accent);
      border-color: var(--accent);
      color: var(--brand-fg);
    }
  `,
})
export class DisplayControls {
  /** Off where the page shows the language elsewhere (the Dashboard under Eva, in the line above its header). */
  readonly language = input(true);
  protected readonly theme = inject(ThemeService);
  protected readonly t = inject(Language).t;
  protected readonly themes = computed<SelectOption[]>(() => [
    { value: 'simple', label: this.t().themeSimple },
    { value: 'eva', label: this.t().themeEva },
  ]);
  protected readonly modes = computed<SelectOption[]>(() => [
    { value: 'auto', label: this.t().modeAuto },
    { value: 'dark', label: this.t().modeDark },
    { value: 'light', label: this.t().modeLight },
  ]);
  protected readonly colours = computed<SelectOption[]>(() =>
    (Object.keys(ACCENTS) as Accent[]).map((a) => ({ value: a, label: this.t()[ACCENT_KEY[a]] })),
  );

  protected setTheme(value: string) {
    this.theme.set({ theme: value as Theme });
  }
  protected setMode(value: string) {
    this.theme.set({ mode: value as ThemeSetting['mode'] });
  }
  protected setAccent(value: string) {
    this.theme.set({ accent: value as Accent });
  }
}
