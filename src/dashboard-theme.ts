/**
 * F-130-T01: the dashboard's theme tokens for the workspace, framework-free. A port of palette() in
 * web/public/dashboard/dashboard.js (F-047): Theme (eva | simple) × Mode (dark | light) × Accent, every text colour
 * at WCAG AA. test/dashboard-theme.test.ts keeps the two equal for all 24 combinations until F-130-T13 retires the old
 * page. The workspace default is plain (simple · dark); EVA is the optional theme (owner decision 2026-11-25).
 */
export type Theme = 'simple' | 'eva';
export type Mode = 'dark' | 'light';
export type Accent = 'orange' | 'blue' | 'green' | 'violet' | 'ochre' | 'mono';
export interface ThemeChoice {
  theme: Theme;
  mode: Mode;
  accent: Accent;
}
/** F-178-T05: the stored choice; Mode Auto follows the device's light or dark setting. */
export interface ThemeSetting extends Omit<ThemeChoice, 'mode'> {
  mode: Mode | 'auto';
}

export const ACCENTS: Record<Accent, { base: string; tint: string; soft: string; deep: string }> = {
  orange: { base: '#ff6600', tint: '#ffaa66', soft: '#a67c52', deep: '#b34700' },
  blue: { base: '#2a7fff', tint: '#9cc4ff', soft: '#7d97bd', deep: '#1d5fd1' },
  green: { base: '#22c55e', tint: '#8ef0b0', soft: '#74a888', deep: '#166534' },
  violet: { base: '#a855f7', tint: '#d5b0ff', soft: '#9d88bf', deep: '#7e3fc4' },
  ochre: { base: '#d4a017', tint: '#f0cf7a', soft: '#a8925f', deep: '#7a5d00' },
  mono: { base: '#e5e5e5', tint: '#f5f5f5', soft: '#a3a3a3', deep: '#404040' },
};

/**
 * F-194-T01: Mono, a colour beside the accents (owner 2026-12-09): black, white and greys only, in Simple and EVA, so
 * Simple Mono keeps its rounded corners and EVA Mono its square ones. The greys are Bricks' mono (🧱 bricks:F-038-T01,
 * styles/themes/accents.css); every token that held a hue (status, chart series, the EVA cages, the mark) becomes a
 * grey, so a status reads by its icon or word. Surfaces and Simple's tinted text turn to neutral greys too.
 * B-308 (owner 2026-12-15, "mono 9"): the nine project colours are nine greys about 6 L* apart, lightest first in dark.
 */
const MONO = {
  dark: {
    status: {
      ok: '#dddddd',
      warn: '#bbbbbb',
      danger: '#ffffff',
      info: '#9b9b9b',
      green: '#eeeeee',
      orange: '#cccccc',
      blue: '#8b8b8b',
    },
    base: {
      'on-danger': '#000',
      kanji: '#ffffff',
      eva00: '#d4d4d4',
      eva01: '#ababab',
      eva02: '#f5f5f5',
      eva03: '#7d7d7d',
    },
    surface: { bg: '#0a0a0a', panel: '#141414', panel2: '#0f0f0f', land: '#161616', sea: '#0a0a0a' },
    simple: {
      border: '#3a3a3a',
      text: '#ededed',
      muted: '#a3a3a3',
      'hdr-fg': '#a3a3a3',
      title: '#ededed',
      topo: '#333333',
    },
  },
  light: {
    status: {
      ok: '#1f1f1f',
      warn: '#474747',
      danger: '#000000',
      info: '#636363',
      green: '#131313',
      orange: '#2c2c2c',
      blue: '#555555',
    },
    base: {
      'on-danger': '#fff',
      kanji: '#000000',
      eva00: '#262626',
      eva01: '#393939',
      eva02: '#000000',
      eva03: '#717171',
    },
    surface: { bg: '#f5f5f5', panel: '#ffffff', panel2: '#fafafa', land: '#e8e8e8', sea: '#f5f5f5' },
    simple: {
      border: '#d4d4d4',
      text: '#171717',
      muted: '#525252',
      'hdr-fg': '#525252',
      title: '#171717',
      topo: '#c4c4c4',
    },
  },
};

export const DEFAULT_THEME: ThemeSetting = { theme: 'simple', mode: 'auto', accent: 'orange' };

export const isAccent = (value: unknown): value is Accent => typeof value === 'string' && Object.hasOwn(ACCENTS, value);

/** F-163-T07 (owner 2026-12-21): the colour each of the owner's bases starts with. */
const BASE_ACCENTS: Readonly<Record<string, Accent>> = { 'NERV-01': 'orange', 'NERV-02': 'ochre', 'NERV-03': 'green' };

/** F-163-T07: a base's default colour: the one its config says (`base.accent`), else the one of its id. */
export const baseAccent = (baseId: string, said?: unknown): Accent =>
  isAccent(said) ? said : (BASE_ACCENTS[baseId] ?? DEFAULT_THEME.accent);

/** A stored or typed choice, each part checked; anything unknown falls back to the default part, the colour to the base's. */
export function themeChoice(value: unknown, accent = DEFAULT_THEME.accent): ThemeSetting {
  const v = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return {
    theme: v.theme === 'eva' || v.theme === 'simple' ? v.theme : DEFAULT_THEME.theme,
    mode: v.mode === 'light' || v.mode === 'dark' || v.mode === 'auto' ? v.mode : DEFAULT_THEME.mode,
    accent: isAccent(v.accent) ? v.accent : accent,
  };
}

function rgba(hex: string, alpha: number): string {
  return (
    'rgba(' +
    [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',') +
    ',' +
    String(alpha).replace(/^0\./, '.') +
    ')'
  );
}

function mix(hex: string, to: string, t: number): string {
  return (
    '#' +
    [1, 3, 5]
      .map((i) =>
        Math.round(parseInt(hex.slice(i, i + 2), 16) * (1 - t) + parseInt(to.slice(i, i + 2), 16) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      .join('')
  );
}

/** Token name (without the leading --) to colour, for one Theme · Mode · Accent. */
export function palette({ theme, mode, accent }: ThemeChoice): Record<string, string> {
  const a = ACCENTS[accent] ?? ACCENTS.orange,
    eva = theme !== 'simple',
    dark = mode !== 'light';
  if (accent === 'mono') {
    const m = dark ? MONO.dark : MONO.light;
    return Object.assign(hued(theme, mode, a), m.surface, eva ? {} : m.simple, m.status, m.base);
  }
  return hued(theme, mode, a);
}

function hued(theme: Theme, mode: Mode, a: (typeof ACCENTS)[Accent]): Record<string, string> {
  const eva = theme !== 'simple',
    dark = mode !== 'light';
  const status = dark
    ? {
        ok: '#22c55e',
        warn: eva ? '#ffcc00' : '#f59e0b',
        danger: eva ? '#ff0033' : '#ef4444',
        info: eva ? '#00aaff' : '#38bdf8',
        green: '#a3e635',
        orange: eva ? '#ff8800' : '#fb923c',
        blue: eva ? '#2a7fff' : '#3b82f6',
      }
    : {
        ok: '#166534',
        warn: '#a15c07',
        danger: '#b91c1c',
        info: '#075985',
        green: '#3f6212',
        orange: '#9a4708',
        blue: '#1d4ed8',
      };
  const base = dark
    ? {
        'on-danger': '#000',
        kanji: eva ? '#ff0033' : '#ef4444',
        eva00: '#2a7fff',
        eva01: '#9b5cff',
        eva02: '#ff3b30',
        eva03: '#8a8a8a',
      }
    : { 'on-danger': '#fff', kanji: '#b91c1c', eva00: '#1d5fd1', eva01: '#7e3fc4', eva02: '#c0261c', eva03: '#5f5f5f' };
  if (eva && dark)
    return Object.assign(
      {
        bg: '#050508',
        panel: '#0d0d12',
        panel2: '#09090d',
        border: rgba(a.base, 0.4),
        text: a.tint,
        muted: a.soft,
        accent: a.base,
        'hdr-bg': a.base,
        'hdr-fg': '#000',
        'brand-bg': a.base,
        'brand-fg': '#000',
        title: a.tint,
        topo: rgba(a.base, 0.42),
        land: '#0c0a0a',
        sea: '#050508',
        glow: rgba(a.base, 0.35),
      },
      status,
      base,
    );
  if (eva)
    return Object.assign(
      {
        bg: '#f3f1ec',
        panel: '#ffffff',
        panel2: '#f8f7f3',
        border: rgba(a.deep, 0.45),
        text: mix(a.deep, '#000000', 0.5),
        muted: a.deep,
        accent: a.deep,
        'hdr-bg': a.base,
        'hdr-fg': '#000',
        'brand-bg': a.deep,
        'brand-fg': '#fff',
        title: mix(a.deep, '#000000', 0.5),
        topo: rgba(a.deep, 0.35),
        land: '#e8e5de',
        sea: '#f3f1ec',
        glow: rgba(a.deep, 0.25),
      },
      status,
      base,
    );
  if (dark)
    return Object.assign(
      {
        bg: '#0b0c10',
        panel: '#12141a',
        panel2: '#0e1015',
        border: '#2a2e3a',
        text: '#e6e8ee',
        muted: '#8b93a7',
        accent: a.base,
        'hdr-bg': 'transparent',
        'hdr-fg': '#8b93a7',
        'brand-bg': a.base,
        'brand-fg': '#000',
        title: '#e6e8ee',
        topo: '#2f3646',
        land: '#151922',
        sea: '#0b0c10',
        glow: rgba(a.base, 0.3),
      },
      status,
      base,
    );
  return Object.assign(
    {
      bg: '#f4f5f7',
      panel: '#ffffff',
      panel2: '#f7f8fa',
      border: '#d8dde8',
      text: '#1a1d26',
      muted: '#5c657a',
      accent: a.deep,
      'hdr-bg': 'transparent',
      'hdr-fg': '#5c657a',
      'brand-bg': a.deep,
      'brand-fg': '#fff',
      title: '#1a1d26',
      topo: '#c3cad8',
      land: '#e9ecf2',
      sea: '#f4f5f7',
      glow: rgba(a.deep, 0.25),
    },
    status,
    base,
  );
}

/** The tokens keyed by custom property (`--bg`), for the document root (set through CSSOM by web/src/theme.ts, CSP-safe). */
export function tokenStyle(choice: ThemeChoice): Record<string, string> {
  const p = palette(choice);
  const tokens = Object.fromEntries(Object.entries(p).map(([k, v]) => ['--' + k, v]));
  if (choice.accent !== 'mono') return tokens;
  // F-194-T01: a Bricks component that reads its own colour tokens, not NERV's, turns grey under Mono too.
  return Object.assign(tokens, {
    '--bx-accent': p.accent!,
    '--bx-focus': p.accent!,
    '--bx-on-accent': p['brand-fg']!,
    '--bx-ok': p.ok!,
    '--bx-warn': p.warn!,
    '--bx-danger': p.danger!,
    '--bx-info': p.info!,
    '--bx-on-status': p['on-danger']!,
    '--bx-series-green': p.green!,
    '--bx-series-orange': p.orange!,
    '--bx-series-blue': p.blue!,
    '--bx-series-violet': p.eva01!,
  });
}
