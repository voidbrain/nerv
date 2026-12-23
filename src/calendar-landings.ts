/**
 * F-191-T04: the Landing zone's trains as the Timeline calendar's landings (🧱 Bricks bx-calendar, F-073-T01): each
 * train or single PR on its day at its expected merge time, a landed one at its merge time. Plain TypeScript.
 */
import { isoDay } from './forecast.ts';
import type { LandingTrainView } from './landing-zone.ts';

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
 * A landed train at its merge time; an open one at its start plus `hoursOf(repo)`, the measured landing time
 * (F-170-T24). One with no time to place it at (no start, or no landing time measured) is left out.
 */
export function calendarLandings(
  trains: readonly LandingTrainView[],
  hoursOf: (repo: string) => number | null,
): CalendarLandingView[] {
  return trains.flatMap((x) => {
    const hours = hoursOf(x.repo);
    const at =
      x.landed && x.mergedAt
        ? Date.parse(x.mergedAt)
        : !x.landed && x.startedAt && hours !== null
          ? Date.parse(x.startedAt) + hours * 3600_000
          : NaN;
    if (Number.isNaN(at)) return [];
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
