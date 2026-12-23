import { computed, DOCUMENT, effect, inject, Service, signal } from '@angular/core';
import { palette, themeChoice, tokenStyle, type Mode, type ThemeSetting } from '../../src/dashboard-theme.ts';

/**
 * F-130-T01: the workspace theme, Theme · Mode · Accent from the dashboard (F-047), plain by default and EVA optional.
 * B-588: it sets the tokens on the document root, so every `var(--…)` reads the chosen palette: each page, and what
 * stands outside one. The choice is a per-viewer convenience kept in this browser only; without storage the page
 * starts on the default.
 */
const PREFS = 'nerv.workspace.theme';
/** F-130-T12: the Eva theme's CRT overlay, off by default, kept in this browser like the theme. */
const CRT = 'nerv.workspace.crt';
/** B-588: the chosen mode and its two backgrounds, read by public/theme-start.js before the first paint. */
const START = 'nerv.workspace.start';

@Service()
export class ThemeService {
  readonly choice = signal<ThemeSetting>(themeChoice(this.load()));
  /** F-178-T05: the device's light or dark setting, kept current while the page is open. */
  private readonly deviceDark = this.followDevice();
  /** The mode drawn: the chosen one, or the device's under Auto. */
  readonly mode = computed<Mode>(() => {
    const mode = this.choice().mode;
    return mode !== 'auto' ? mode : this.deviceDark() ? 'dark' : 'light';
  });
  readonly tokens = computed(() => tokenStyle({ ...this.choice(), mode: this.mode() }));
  readonly crt = signal(this.stored(CRT) === 'on');

  constructor() {
    const document = inject(DOCUMENT);
    const root = document.documentElement;
    let set: string[] = [];
    effect(() => {
      const tokens = this.tokens(),
        choice = this.choice();
      for (const name of set) if (!(name in tokens)) root.style.removeProperty(name);
      for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
      set = Object.keys(tokens);
      root.style.colorScheme = this.mode();
      root.dataset['accent'] = choice.accent;
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', tokens['--bg']!);
      const bg = (mode: Mode) => palette({ ...choice, mode })['bg'];
      try {
        localStorage.setItem(START, JSON.stringify({ mode: choice.mode, dark: bg('dark'), light: bg('light') }));
      } catch {
        /* storage blocked: the first paint has the default background */
      }
    });
  }

  setCrt(on: boolean): void {
    this.crt.set(on);
    try {
      localStorage.setItem(CRT, on ? 'on' : 'off');
    } catch {
      /* storage blocked: not remembered */
    }
  }

  set(part: Partial<ThemeSetting>): void {
    this.choice.set(themeChoice({ ...this.choice(), ...part }));
    try {
      localStorage.setItem(PREFS, JSON.stringify(this.choice()));
    } catch {
      /* storage blocked: not remembered */
    }
  }

  private followDevice() {
    const query = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
    const dark = signal(query?.matches ?? true);
    query?.addEventListener('change', (e) => dark.set(e.matches));
    return dark.asReadonly();
  }

  private load(): unknown {
    try {
      return JSON.parse(this.stored(PREFS) ?? 'null');
    } catch {
      return null;
    }
  }

  private stored(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
}
