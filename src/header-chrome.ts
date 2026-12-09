/**
 * F-130-T12: the header chrome of the workspace, ported from the old dashboard's dashboard.js (the clock with its date
 * and time zone, the build number with the commit to copy, the CRT bands of the Eva theme). Plain TypeScript, no
 * framework: the components only draw what these functions return. Italian and English.
 */
import { formatDate, type DateLanguage } from './dates.ts';

export interface BuildButton {
  /** "v0.1.0", or the short-lived "copied" / "copy failed" after a click. */
  text: string;
  title: string;
  label: string;
  /** The commit to copy; empty outside a git checkout. */
  copy: string;
}

const WORDS = {
  en: {
    commit: (c: string) => `Commit ${c} · click to copy`,
    none: 'Not a git checkout: no commit to copy',
    copied: 'copied',
    failed: 'copy failed',
  },
  it: {
    commit: (c: string) => `Commit ${c} · clic per copiarlo`,
    none: 'Non è un checkout git: nessun commit da copiare',
    copied: 'copiato',
    failed: 'copia non riuscita',
  },
} as const;

/** The running build beside the clock (owner, 2026-11-06): the commit on hover, copied on click; none without a version. */
export function buildButton(build: unknown, language: DateLanguage): BuildButton | null {
  const b = (build ?? {}) as { version?: unknown; commit?: unknown; shortCommit?: unknown };
  if (typeof b.version !== 'string' || !b.version) return null;
  const copy =
    typeof b.shortCommit === 'string' && b.shortCommit ? b.shortCommit : typeof b.commit === 'string' ? b.commit : '';
  const w = WORDS[language];
  const about = copy ? w.commit(copy) : w.none;
  return { text: 'v' + b.version, title: about, label: `v${b.version}, ${about}`, copy };
}

/** What the build button says for a moment after a copy. */
export function copyWord(ok: boolean, language: DateLanguage): string {
  return ok ? WORDS[language].copied : WORDS[language].failed;
}

/** This browser's time zone, which the clock names. */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The clock: the time to the second, the short day with the time zone, and the full day on hover. */
export function clockLine(
  now: Date,
  language: DateLanguage,
  timeZone: string,
): { time: string; day: string; full: string } {
  const day = formatDate(now.toISOString(), language, { now, timeZone });
  return { time: now.toTimeString().slice(0, 8), day: `${day.short} · ${timeZone}`, full: day.full };
}

export interface BandPass {
  frames: { transform: string; offset: number; easing: string }[];
  duration: number;
  wait: number;
}

/** One pass of a CRT band down (band 0) or up (band 1) the screen, with uneven stops, as dashboard.js draws it. */
export function crtBandPass(index: number, random: () => number = Math.random): BandPass {
  const positions = [-3, 20 + random() * 20, 55 + random() * 20, 103];
  if (random() < 0.35) positions.splice(2, 0, positions[1] - 8 - random() * 10);
  if (random() < 0.3) positions.splice(2, 0, positions[1]);
  const weights = positions.slice(1).map(() => 0.7 + random() * 0.9);
  const total = weights.reduce((sum, value) => sum + value, 0);
  let elapsed = 0;
  return {
    frames: positions.map((position, i) => {
      if (i) elapsed += weights[i - 1];
      return {
        transform: 'translateY(' + (index ? 100 - position : position) + 'vh)',
        offset: i === positions.length - 1 ? 1 : elapsed / total,
        easing: 'cubic-bezier(.4,0,.6,1)',
      };
    }),
    duration: (index ? 6500 : 4500) + random() * 3500,
    wait: (index ? 7000 : 4500) + random() * (index ? 7000 : 5500),
  };
}

/** How many isolated noise pixels a frame draws: sparse, never a translucent field. */
export function crtNoiseCount(width: number, height: number): number {
  return Math.min(1800, Math.ceil(width * height * 0.00045));
}

/** The bands and noise move only with CRT on, in Eva, with motion allowed and the page shown. */
export function crtMoving(state: { crt: boolean; eva: boolean; reducedMotion: boolean; hidden: boolean }): boolean {
  return state.crt && state.eva && !state.reducedMotion && !state.hidden;
}
