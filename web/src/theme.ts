import { computed, Service, signal } from '@angular/core';
import { themeChoice, tokenStyle, type ThemeChoice } from '../../src/dashboard-theme.ts';

/**
 * F-130-T01: the workspace theme, Theme · Mode · Accent from the dashboard (F-047), plain by default and EVA optional.
 * A layout binds `tokens()` on its host, so every `var(--…)` inside reads the chosen palette. The choice is a
 * per-viewer convenience kept in this browser only; without storage the page starts on the default.
 */
const PREFS = 'nerv.workspace.theme';
/** F-130-T12: the Eva theme's CRT overlay, off by default, kept in this browser like the theme. */
const CRT = 'nerv.workspace.crt';

@Service()
export class ThemeService {
  readonly choice = signal<ThemeChoice>(themeChoice(this.load()));
  readonly tokens = computed(() => tokenStyle(this.choice()));
  readonly crt = signal(this.stored(CRT) === 'on');

  setCrt(on: boolean): void {
    this.crt.set(on);
    try {
      localStorage.setItem(CRT, on ? 'on' : 'off');
    } catch {
      /* storage blocked: not remembered */
    }
  }

  set(part: Partial<ThemeChoice>): void {
    this.choice.set(themeChoice({ ...this.choice(), ...part }));
    try {
      localStorage.setItem(PREFS, JSON.stringify(this.choice()));
    } catch {
      /* storage blocked: not remembered */
    }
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
