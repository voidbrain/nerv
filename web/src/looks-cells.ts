import type { TableCell } from '@voidbrain/bricks/patterns';
import { formatDate } from '../../src/dates.ts';
import type { LookState } from '../../src/keeper-proofs.ts';
import { liveIndexAgeMinutes } from '../../src/live-index.ts';
import { LOOKS_WORDS } from './looks-words.ts';

/** Older than this, a time is said by its day and hour. */
const MINUTES_UP_TO = 120;

/** F-256-T19: the state of a look in words beside an icon; only `ok` is green. */
export function lookCell(state: LookState, language: 'en' | 'it'): TableCell {
  return {
    kind: 'text',
    label: LOOKS_WORDS[language].states[state],
    icon: state === 'ok' ? 'check' : 'warning',
    tone: state === 'ok' ? 'ok' : state === 'found' || state === 'stuck' ? 'danger' : 'warn',
  };
}

/** How long ago, with the whole date in its hint. */
export function agoCell(at: string | null, now: Date, language: 'en' | 'it'): TableCell {
  const w = LOOKS_WORDS[language];
  const minutes = liveIndexAgeMinutes(at, now.getTime());
  if (!at || minutes === null) return w.noTime;
  const date = formatDate(at, language);
  const label = minutes <= MINUTES_UP_TO ? w.minutes.replace('{n}', String(minutes)) : `${date.short}, ${date.time}`;
  return { kind: 'text', label, hint: date.full };
}
