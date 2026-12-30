import type { TableCell } from '@voidbrain/bricks/patterns';
import { formatDate } from '../../src/dates.ts';
import { liveIndexAgeMinutes } from '../../src/live-index.ts';

/** Older than this, a time is said by its day and hour. */
const MINUTES_UP_TO = 120;

/** F-256-T14, F-256-T15: how old something is, the whole date in its hint; a time nobody knows is said, never 0. */
export function ageCell(
  at: string | null,
  now: Date,
  language: 'en' | 'it',
  words: { minutes: string; noTime: string },
  more = '',
): TableCell {
  const minutes = liveIndexAgeMinutes(at, now.getTime());
  if (!at || minutes === null) return words.noTime + more;
  const date = formatDate(at, language);
  const label =
    minutes <= MINUTES_UP_TO ? words.minutes.replace('{n}', String(minutes)) : `${date.short}, ${date.time}`;
  return { kind: 'text', label: label + more, hint: date.full };
}
