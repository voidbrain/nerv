/**
 * F-216-T10: what a coding job came to, as its page says it (docs/design/F-216/job-page-1440.png), pure parts: the one
 * word of its result, and its facts as tiles, in both languages. What NERV does not know is said so. No framework.
 */
import type { CodingRun } from './coding-job-history.ts';
import { offersJobActions, type CodingJobRetry } from './coding-job-output.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import { paidBy, span, tokenCount, usedWords } from './job-panel.ts';

const WORDS = {
  en: {
    results: {
      running: 'Running',
      finished: 'Finished',
      'no-changes': 'No changes',
      failed: 'Failed',
      stopped: 'Stopped',
    },
    prStates: { open: 'open', merged: 'merged', closed: 'closed' },
    tests: 'Tests',
    passed: (n: number) => `${n} passed`,
    failed: (n: number) => (n ? `${n} failed` : 'none failed'),
    noReport: 'no report',
    files: 'Files changed',
    took: 'Took',
    to: 'to',
    from: 'from',
    cost: 'Cost',
    subscription: 'Subscription',
    account: (agent: string) => `${agent} subscription`,
    local: 'Local model',
    credit: 'API credit',
    startedBy: 'Started by',
    you: 'You',
    byHand: 'by hand',
    queue: 'Queue',
    batch: 'batch',
    lane: 'lane',
    none: 'none',
    noPr: 'NERV opened none',
    notPushed: 'nothing pushed',
    unknown: 'not known',
    notKept: 'not kept',
  },
  it: {
    results: {
      running: 'In corso',
      finished: 'Finito',
      'no-changes': 'Nessuna modifica',
      failed: 'Fallito',
      stopped: 'Fermato',
    },
    prStates: { open: 'aperta', merged: 'unita', closed: 'chiusa' },
    tests: 'Test',
    passed: (n: number) => (n === 1 ? '1 superato' : `${n} superati`),
    failed: (n: number) => (n ? (n === 1 ? '1 fallito' : `${n} falliti`) : 'nessuno fallito'),
    noReport: 'nessun resoconto',
    files: 'File modificati',
    took: 'Durata',
    to: '-',
    from: 'dal',
    cost: 'Costo',
    subscription: 'Abbonamento',
    account: (agent: string) => `abbonamento ${agent}`,
    local: 'Modello locale',
    credit: 'credito API',
    startedBy: 'Avviato da',
    you: 'Te',
    byHand: 'a mano',
    queue: 'Coda',
    batch: 'lotto',
    lane: 'corsia',
    none: 'nessuna',
    noPr: 'NERV non ne ha aperte',
    notPushed: 'niente inviato',
    unknown: 'non noto',
    notKept: 'non salvato',
  },
} as const;

const LOOK = {
  running: { icon: 'play', tone: 'accent' },
  finished: { icon: 'check', tone: 'ok' },
  'no-changes': { icon: 'minus', tone: 'neutral' },
  failed: { icon: 'error', tone: 'danger' },
  stopped: { icon: 'stop', tone: 'neutral' },
} as const;

/** The result as one word, with its icon (🧱 Bricks) and tone. */
export function resultOf(run: Pick<CodingRun, 'result'>, language: DateLanguage) {
  return { word: WORDS[language].results[run.result], ...LOOK[run.result] };
}

/**
 * F-216-T11: what an ended job offers on its page: a failed or stopped one can be tried again when NERV knows what it was
 * started with; changes can be asked while its folder is there and its PR is not merged.
 */
export function jobOffers(run: CodingRun): { retry?: CodingJobRetry; ask: boolean } {
  return {
    ...(run.retry ? { retry: run.retry } : {}),
    ask: offersJobActions(run.state) && !run.noFolder && run.prState !== 'merged',
  };
}

/** F-216-T11: all the words a job tried again starts with, its steps too; the owner reads them before the press. */
export function retryText(retry: CodingJobRetry): string {
  return [retry.prompt, ...(retry.steps ?? []).map((step, i) => `${i + 1}. ${step}`)].join('\n\n');
}

/** "#9001, merged", for the link to a job's PR. */
export function prWords(run: Pick<CodingRun, 'pr' | 'prState'>, language: DateLanguage): string {
  return [`#${run.pr}`, run.prState && WORDS[language].prStates[run.prState]].filter(Boolean).join(', ');
}

export interface JobFact {
  label: string;
  value: string;
  detail: string;
  /** What stands there where the tile is narrow. */
  narrow?: { value: string; detail: string };
}

/** The facts of a run that has ended. */
export function jobFacts(
  run: CodingRun,
  language: DateLanguage,
  options: { timeZone?: string; now?: Date } = {},
): JobFact[] {
  const w = WORDS[language];
  const missing = run.older ? w.notKept : w.unknown;
  const day = (iso: string) => {
    const at = formatDate(iso, language, options);
    return { ...at, whole: `${at.short} ${at.time}` };
  };

  const pr: JobFact =
    run.pr === undefined
      ? { label: 'PR', value: w.none, detail: run.pushed === false ? w.notPushed : w.noPr }
      : {
          label: 'PR',
          value: prWords(run, language).replace(',', ''),
          detail: run.prEnded ? day(run.prEnded).whole : '',
        };

  const { passed, failed } = run.tests ?? {};
  const counts = [failed ? w.failed(failed) : '', passed === undefined ? '' : w.passed(passed)].filter(Boolean);
  const tests: JobFact = {
    label: w.tests,
    value: counts[0] ?? missing,
    detail: counts[1] ?? (failed === 0 && counts.length ? w.failed(0) : counts.length || run.older ? '' : w.noReport),
  };

  const files: JobFact = {
    label: w.files,
    value: run.filesChanged === undefined ? missing : String(run.filesChanged),
    detail: run.filesChanged && run.lines ? `+${run.lines.added} −${run.lines.removed}` : '',
  };

  const from = day(run.started);
  const to = run.ended ? day(run.ended) : undefined;
  const took: JobFact = {
    label: w.took,
    value: run.ended ? span(Date.parse(run.ended) - Date.parse(run.started)) : w.unknown,
    detail: to ? `${from.whole} ${w.to} ${to.short === from.short ? to.time : to.whole}` : `${w.from} ${from.whole}`,
  };

  const tokens = run.spend?.tokens ? usedWords(run, tokenCount(run.spend.tokens, language), language) : '';
  const cost: JobFact = { label: w.cost, value: missing, detail: '' };
  const paid = paidBy(run);
  if (paid === 'credit') {
    if (run.spend) cost.value = `$${run.spend.costUsd.toFixed(2)}`;
    cost.detail = [tokens, w.credit].filter(Boolean).join(' · ');
  } else if (tokens && paid === 'subscription') {
    const agent = run.agent === 'codex' ? 'Codex' : 'Claude';
    cost.value = w.subscription;
    cost.detail = `${tokens} · ${agent}`;
    cost.narrow = { value: tokens, detail: w.account(agent) };
  } else if (tokens && paid === 'local') {
    cost.value = w.local;
    cost.detail = tokens;
    cost.narrow = { value: tokens, detail: w.local };
  } else if (tokens) {
    cost.value = tokens;
    cost.detail = run.agent;
  }

  const by: JobFact = { label: w.startedBy, value: missing, detail: '' };
  if (run.queue !== undefined) {
    by.value = `${w.queue} ${run.queue}`;
    if (run.batch !== undefined) by.detail = `${w.batch} ${run.batch}`;
  } else if (run.lane) {
    by.value = 'NERV';
    by.detail = `${w.lane} ${run.lane}`;
  } else if (run.actor?.onBehalfOf === 'owner') {
    by.value = w.you;
    by.detail = w.byHand;
  }
  return [pr, tests, files, took, cost, by];
}
