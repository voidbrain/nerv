import { Component, inject, input } from '@angular/core';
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
  imports: [LanguageControl],
  template: `
    @if (language()) {
      <nerv-language-control />
    }
    <label
      >{{ t().themeLabel }}
      <select #themeSel [value]="theme.choice().theme" (change)="setTheme(themeSel.value)">
        <option value="simple">{{ t().themeSimple }}</option>
        <option value="eva">{{ t().themeEva }}</option>
      </select></label
    >
    <label
      >{{ t().modeLabel }}
      <select #modeSel [value]="theme.choice().mode" (change)="setMode(modeSel.value)">
        <option value="auto">{{ t().modeAuto }}</option>
        <option value="dark">{{ t().modeDark }}</option>
        <option value="light">{{ t().modeLight }}</option>
      </select></label
    >
    <label
      >{{ t().colourLabel }}
      <select #accentSel [value]="theme.choice().accent" (change)="setAccent(accentSel.value)">
        @for (a of accents; track a) {
          <option [value]="a" [selected]="a === theme.choice().accent">{{ t()[accentKey[a]] }}</option>
        }
      </select></label
    >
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
      color: var(--nerv-display-fg, var(--hdr-fg));
    }
    select {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 4px;
    }
    select:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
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
  protected readonly accents = Object.keys(ACCENTS) as Accent[];
  protected readonly accentKey = ACCENT_KEY;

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
