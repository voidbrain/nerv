/**
 * F-216-T09: every coding job in one list (docs/design/F-216/jobs-list-1440.png), pure parts: a job's cells in words, in
 * both languages, the filters in the page's address, and pages put together. What NERV does not know is said so. No
 * framework.
 */
import { RUN_RESULTS, type CodingRun, type CodingRunsPage } from './coding-job-history.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import { resultOf } from './job-page.ts';
import { paidBy, shortCount, span, tokenCount, usedWords } from './job-panel.ts';

const WORDS = {
  en: {
    soFar: 'so far',
    prStates: { open: 'open', merged: 'merged', closed: 'closed' },
    passed: (n: number) => `${n} passed`,
    failed: (n: number) => `${n} failed`,
    none: 'none',
    noPr: 'none',
    unknown: 'not known',
    notKept: 'not kept',
    subscription: 'subscription',
    local: 'local model',
    interrupted: 'NERV stopped while this job ran.',
    jobs: (n: number) => (n === 1 ? '1 job' : `${n} jobs`),
    running: (n: number) => `${n} running`,
    shown: (n: number) => `${n} shown`,
  },
  it: {
    soFar: 'finora',
    prStates: { open: 'aperta', merged: 'unita', closed: 'chiusa' },
    passed: (n: number) => (n === 1 ? '1 superato' : `${n} superati`),
    failed: (n: number) => (n === 1 ? '1 fallito' : `${n} falliti`),
    none: 'nessuno',
    noPr: 'nessuna',
    unknown: 'non noto',
    notKept: 'non salvato',
    subscription: 'abbonamento',
    local: 'modello locale',
    interrupted: 'NERV si è fermato mentre questo lavoro era in corso.',
    jobs: (n: number) => (n === 1 ? '1 lavoro' : `${n} lavori`),
    running: (n: number) => `${n} in corso`,
    shown: (n: number) => (n === 1 ? '1 mostrato' : `${n} mostrati`),
  },
} as const;

/** The drawing's amber for a stopped job: in a table no badge says it. */
const TONES = { running: 'accent', finished: 'ok', 'no-changes': 'muted', failed: 'danger', stopped: 'warn' } as const;
const WHY = 300;

const tokensOf = (run: CodingRun) => run.spend?.tokens || run.tokensSoFar || 0;
const lasted = (run: CodingRun, now: Date) => {
  const end = run.state === 'running' ? now.getTime() : run.ended ? Date.parse(run.ended) : NaN;
  return end - Date.parse(run.started);
};

/** What a job's row says, each cell on one line. */
export function jobCells(run: CodingRun, language: DateLanguage, options: { timeZone?: string; now: Date }) {
  const w = WORDS[language];
  const missing = run.older ? w.notKept : w.unknown;
  const at = formatDate(run.started, language, { ...options, relative: true });
  const today = formatDate(options.now.toISOString(), language, { ...options, relative: true });
  const time = lasted(run, options.now);
  const { passed, failed } = run.tests ?? {};
  const tokens = tokensOf(run);
  const pr =
    run.pr === undefined ? '' : [`#${run.pr}`, run.prState && w.prStates[run.prState]].filter(Boolean).join(' ');
  const paid = run.older ? undefined : paidBy(run);
  const cost = paid === 'credit' ? run.spend && `$${run.spend.costUsd.toFixed(2)}` : paid && w[paid];
  return {
    agent: [run.agent, run.model?.replace(/^claude-/, '')].filter(Boolean).join(' · '),
    started: `${at.relative === today.relative ? at.relative : at.short} ${at.time}`,
    took: Number.isNaN(time) ? w.unknown : `${span(time)}${run.state === 'running' ? ` ${w.soFar}` : ''}`,
    result: { word: resultOf(run, language).word, icon: resultOf(run, language).icon, tone: TONES[run.result] },
    pr: pr || (run.older ? w.notKept : w.noPr),
    tests: failed ? w.failed(failed) : passed !== undefined ? w.passed(passed) : run.older ? w.notKept : w.none,
    tokens: tokens ? usedWords(run, shortCount(tokens), language) : missing,
    cost: cost || missing,
    /** For a phone card, in one line: only what is known. */
    known: [pr, tokens && usedWords(run, tokenCount(tokens, language), language), cost].filter(Boolean).join(' · '),
    /** Why it did not finish; the job's page says the whole of it. */
    why:
      run.result === 'running' || run.result === 'finished'
        ? ''
        : (run.detail ?? (run.interrupted ? w.interrupted : '')).slice(0, WHY),
  };
}

/** What the columns whose words do not sort are sorted by; what is not known comes first. */
export function jobSort(run: CodingRun, now: Date) {
  return {
    started: Date.parse(run.started),
    took: lasted(run, now) || -1,
    tokens: tokensOf(run) || -1,
    cost: run.billing === 'api-credit' ? (run.spend?.costUsd ?? -1) : 0,
  };
}

/** "128 jobs · 1 running · 7 shown". */
export function jobsCount(of: { total: number; running: number }, shown: number, language: DateLanguage): string {
  const w = WORDS[language];
  return [w.jobs(of.total), w.running(of.running), w.shown(shown)].join(' · ');
}

export const PERIODS = ['7', '30', '90', 'all'] as const;
const NO_FILTER = { q: '', project: '', agent: '', result: '', by: '', period: '30' };
/** The filters by their id, as the bar holds them; an empty one asks for nothing. */
export type JobsFilter = typeof NO_FILTER;
const KEYS = Object.keys(NO_FILTER) as (keyof JobsFilter)[];
const ALLOWED: Partial<Record<keyof JobsFilter, readonly string[]>> = {
  result: RUN_RESULTS,
  by: ['queue', 'hand'],
  period: PERIODS,
};

/** As long as `codingRunsQuery` takes a value. */
const LONGEST = 200;

/** The filters an address (or the bar) holds; a value the list does not know is left out. */
export function jobsFilter(from: Readonly<Record<string, string | undefined>>): JobsFilter {
  const filter = { ...NO_FILTER };
  for (const key of KEYS) {
    const value = from[key]?.slice(0, LONGEST);
    if (value && (ALLOWED[key]?.includes(value) ?? true)) filter[key] = value;
  }
  return filter;
}

/** The address of a filter: only what differs from the plain list. */
export function jobsAddress(filter: JobsFilter): Record<keyof JobsFilter, string | null> {
  return Object.fromEntries(KEYS.map((k) => [k, filter[k] === NO_FILTER[k] ? null : filter[k]])) as Record<
    keyof JobsFilter,
    string | null
  >;
}

/** The question for `GET /api/coding/runs`. */
export function jobsQuery(filter: JobsFilter, now: Date, before?: string): string {
  const { period, ...asked } = filter;
  const params = new URLSearchParams(Object.entries(asked).filter(([, v]) => v));
  if (period !== 'all') params.set('since', new Date(now.getTime() - Number(period) * 86_400_000).toISOString());
  if (before) params.set('before', before);
  return params.toString();
}

/** A newly read first page above the older pages that are already there. */
export function mergeRuns(kept: readonly CodingRun[], page: CodingRunsPage): CodingRun[] {
  const last = page.runs.at(-1);
  if (!last || !page.next) return page.runs;
  const older = (r: CodingRun) => (r.started === last.started ? r.jobId < last.jobId : r.started < last.started);
  return [...page.runs, ...kept.filter(older)];
}
