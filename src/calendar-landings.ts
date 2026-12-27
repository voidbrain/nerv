/**
 * F-191-T04: the Landing zone's trains as the Timeline calendar's landings (🧱 Bricks bx-calendar, F-073-T01): each
 * train or single PR on its day at its expected merge time, a landed one at its merge time. Plain TypeScript.
 */
import { isoDay } from './forecast.ts';
import type { LandingTrainView } from './landing-zone.ts';
import { localInstant, type TimelineBar } from './timeline-rows.ts';

export interface CalendarLandingView {
  /** The River's train id, `<repo>#<number>`. */
  id: string;
  date: string;
  kind: 'train' | 'pr';
  prs: number;
  /** Local "HH:MM". */
  at: string;
  state: 'queued' | 'running' | 'merged' | 'failed';
}

const STATE = { passed: 'running', running: 'running', waiting: 'queued', failed: 'failed' } as const;

/**
 * A landed train's merge time in ms; an open one's start plus `hours`, its repository's measured landing time
 * (F-170-T24); null with no time to place it at (no start, or no landing time measured).
 */
function mergeTime(x: LandingTrainView, hours: number | null): number | null {
  if (x.landed) return x.mergedAt ? Date.parse(x.mergedAt) : null;
  return x.startedAt && hours !== null ? Date.parse(x.startedAt) + hours * 3600_000 : null;
}

/** Each train at its merge time; one without is left out. */
export function calendarLandings(
  trains: readonly LandingTrainView[],
  hoursOf: (repo: string) => number | null,
): CalendarLandingView[] {
  return trains.flatMap((x) => {
    const at = mergeTime(x, hoursOf(x.repo));
    if (at === null) return [];
    const d = new Date(at);
    return [
      {
        id: `${x.repo}#${x.number ?? 'lander'}`,
        date: isoDay(at),
        kind: x.members.length > 1 ? 'train' : 'pr',
        prs: x.members.length,
        at: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`,
        state: x.landed ? 'merged' : STATE[x.checks],
      },
    ];
  });
}

/** The Gantt's row group of the landings; no area has this ID (the areas' are the solution's own). */
export const LANDINGS = 'landings';

/** bx-gantt draws an area's colour, not a tone, so a landing's state gives its colour here; its words say it too. */
const COLOUR = {
  passed: '--bx-accent',
  running: '--bx-accent',
  waiting: '--bx-text-muted',
  failed: '--bx-danger',
} as const;

/** F-191-T20: each train or single PR as a bar of the Timeline's Gantt, from its start to its (expected) merge time. */
export function landingBars(
  trains: readonly LandingTrainView[],
  hoursOf: (repo: string) => number | null,
  words: {
    group: string;
    /** The train with its PRs and their checks in words. */
    text: (x: LandingTrainView) => { label: string; detail: string };
    icon: (repo: string) => string | null;
  },
): TimelineBar[] {
  return trains.flatMap((x) => {
    const at = mergeTime(x, hoursOf(x.repo));
    if (at === null) return [];
    const icon = words.icon(x.repo);
    return [
      {
        id: `${x.repo}#${x.number ?? 'lander'}`,
        ...words.text(x),
        group: LANDINGS,
        groupLabel: words.group,
        colorToken: x.landed ? '--bx-ok' : COLOUR[x.checks],
        ...(icon ? { icon } : {}),
        short: x.number === null ? x.members.map((m) => `#${m}`).join(' ') : `#${x.number}`,
        start: localInstant(x.startedAt ? Date.parse(x.startedAt) : at),
        end: localInstant(at),
        tone: 'neutral' as const,
      },
    ];
  });
}
