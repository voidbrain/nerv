import type { Lang } from '../../src/lang.ts';
import { formatDate } from '../../src/dates.ts';
import type { WorkingMarker } from '../../src/working-marker.ts';
import type { Language } from './language.ts';

type Texts = ReturnType<Language['t']>;

/** F-164-T05: a short marker: the agent and its start, a claim and its start, or the PR. */
export function workingShort(w: WorkingMarker, t: Texts, lang: Lang): string {
  if (w.source === 'pr') return t.wgWorkingPrShort.replace('{n}', '' + w.pr);
  const time = w.since ? formatDate(w.since, lang).time : '';
  const short = w.source === 'job' ? t.wgWorkingJobShort.replace('{agent}', w.agent) : t.wgWorkingClaimShort;
  return time ? `${short} · ${time}` : short;
}

/** F-164-T05: the marker in words, naming its source and age, for hover, screen readers and the step panel. */
export function workingFull(w: WorkingMarker, t: Texts, lang: Lang): string {
  if (w.source === 'pr') return t.wgWorkingPr.replace('{n}', '' + w.pr);
  const since = w.since ? formatDate(w.since, lang).full : '';
  const text =
    w.source === 'job'
      ? t.wgWorkingJob.replace('{job}', w.job).replace('{agent}', w.agent)
      : t.wgWorkingClaim.replace('{who}', w.owner);
  return since ? `${text}, ${t.wgWorkingSince.replace('{t}', since)}` : text;
}
