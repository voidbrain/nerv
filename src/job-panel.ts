/**
 * F-216-T03: a coding job as its panel says it, pure parts: each stored action as a row of 🧱 Bricks' action timeline,
 * what a row opens to, and the header's lines, in both languages. No framework, no I/O.
 */
import type { CodingRunResult } from './coding-job-history.ts';
import { wentOn, type CodingJobSummary } from './coding-job-output.ts';
import { formatDate, type DateLanguage } from './dates.ts';
import type { JobAction, JobActionsRead } from './job-events.ts';

/** A row in the shape of Bricks' `TimelineAction`. */
export interface JobRow {
  id: string;
  kind:
    | 'read'
    | 'edit'
    | 'write'
    | 'search'
    | 'run'
    | 'test-pass'
    | 'test-fail'
    | 'commit'
    | 'pull-request'
    | 'message'
    | 'waiting'
    | 'error';
  title: string;
  result?: string;
  time: string;
  datetime: string;
  running?: boolean;
  /** What the open row shows. */
  detail: string;
}

/** The words of the panel; the timeline's own (its kinds, folds and buttons) are named as Bricks names them. */
const WORDS = {
  en: {
    passed: (n: number) => `${n} passed`,
    failed: (n: number) => `${n} failed`,
    opened: (pr: number) => `opened #${pr}`,
    started: 'started',
    soFar: (time: string) => `${time} so far`,
    files: (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`,
    took: (time: string) => `took ${time}`,
    goesOn: (day: string, time: string) => `goes on after ${day ? `${day} ` : ''}${time}`,
    subscription: (agent: string) => `${agent} subscription`,
    local: 'local model',
    credit: 'API credit',
    tokens: (n: number) => (n === 1 ? 'token' : 'tokens'),
    upTo: 'up to',
  },
  it: {
    passed: (n: number) => (n === 1 ? '1 superato' : `${n} superati`),
    failed: (n: number) => (n === 1 ? '1 fallito' : `${n} falliti`),
    opened: (pr: number) => `aperta #${pr}`,
    started: 'iniziato',
    soFar: (time: string) => `${time} finora`,
    files: (n: number) => (n ? `${n} file` : 'nessun file'),
    took: (time: string) => `durato ${time}`,
    goesOn: (day: string, time: string) => `riprende dopo ${day ? `il ${day} alle` : 'le'} ${time}`,
    subscription: (agent: string) => `abbonamento ${agent}`,
    local: 'modello locale',
    credit: 'credito API',
    tokens: () => 'token',
    upTo: 'fino a',
  },
} as const;

/** The actions a page holds after one more read: changed ones in their place, those the service dropped left out. */
export function mergeActions(
  kept: readonly JobAction[],
  read: Pick<JobActionsRead, 'actions' | 'earlier'>,
): JobAction[] {
  const all = new Map(kept.map((a) => [a.seq, a]));
  for (const a of read.actions) all.set(a.seq, a);
  return [...all.values()].filter((a) => a.seq > read.earlier).sort((a, b) => a.seq - b.seq);
}

const quoted = (command: string, flag: string): string | undefined =>
  new RegExp(`\\s${flag}[ =](?:"([^"\\n]+)"|'([^'\\n]+)')`).exec(command)?.slice(1).find(Boolean);

function rowKind(a: JobAction): JobRow['kind'] {
  const failed = !!a.result?.exitCode || !!a.result?.testsFailed;
  switch (a.kind) {
    case 'test':
      // A run that has not ended is a command: neither passed nor failed.
      return !a.end ? 'run' : failed ? 'test-fail' : 'test-pass';
    case 'command':
      return failed ? 'error' : 'run';
    case 'git':
      return failed ? 'error' : /\bgit\b[^|;&]*\scommit\b/.test(a.title) ? 'commit' : 'run';
    case 'pr':
      return failed ? 'error' : 'pull-request';
    default:
      return a.kind;
  }
}

/** What the action was on: the row's icon already says "Read", "Edit" and the like. */
function rowTitle(a: JobAction, kind: JobRow['kind']): string {
  const command = a.details?.command ?? a.title;
  if (kind === 'commit') return quoted(command, '-[a-z]*m') ?? quoted(command, '--message') ?? a.title;
  if (kind === 'pull-request') return quoted(command, '--title') ?? a.title;
  if (kind === 'read' || kind === 'edit' || kind === 'write') return a.details?.files?.[0] ?? a.title;
  if (kind === 'search') {
    const where = a.details?.files?.[0];
    // The word is the same in both languages.
    return a.title.replace(/^(?:Grep|Glob) /, '') + (where ? ` in ${where}` : '');
  }
  return a.title;
}

function rowResult(a: JobAction, kind: JobRow['kind'], language: DateLanguage): string {
  const words = WORDS[language];
  const r = a.result;
  if (kind === 'test-pass' || kind === 'test-fail') {
    const counts = [
      r?.testsPassed === undefined ? '' : words.passed(r.testsPassed),
      r?.testsFailed ? words.failed(r.testsFailed) : '',
    ].filter(Boolean);
    return counts.join(', ') || (r?.exitCode ? `exit ${r.exitCode}` : '');
  }
  if (kind === 'pull-request' && r?.pr !== undefined)
    return /\bpr create\b/.test(a.details?.command ?? a.title) ? words.opened(r.pr) : `#${r.pr}`;
  if (kind === 'search' && r?.files !== undefined) return words.files(r.files);
  return r?.exitCode ? `exit ${r.exitCode}` : '';
}

/** The failing tests with their messages; else the change; else the command and the end of what it printed. */
function rowDetail(a: JobAction): string {
  const failing = a.result?.failing ?? [];
  if (failing.length) return failing.map((f) => `✗ ${f.name}${f.message ? `\n  ${f.message}` : ''}`).join('\n');
  const d = a.details;
  const parts = [d?.command ? `$ ${d.command}` : '', d?.diff ?? '', d?.outputTail?.trimEnd() ?? ''].filter(Boolean);
  return parts.join('\n') || d?.files?.join('\n') || a.title;
}

export function jobRows(
  actions: readonly JobAction[],
  language: DateLanguage,
  options: { timeZone?: string } = {},
): JobRow[] {
  return actions.map((a) => {
    const kind = rowKind(a);
    const result = rowResult(a, kind, language);
    return {
      id: String(a.seq),
      kind,
      title: rowTitle(a, kind),
      ...(result ? { result } : {}),
      time: formatDate(a.start, language, { ...options, seconds: true }).time,
      datetime: a.start,
      ...(a.end ? {} : { running: true }),
      detail: rowDetail(a),
    };
  });
}

/** "9 min", "1 h 5 min"; under a minute "40 s". */
export function span(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return `${Math.max(0, Math.floor(ms / 1000))} s`;
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
}

/** "96k". */
export const shortCount = (n: number): string => (n < 1000 ? String(n) : `${Math.round(n / 1000)}k`);
/** "96k tokens". */
export const tokenCount = (n: number, language: DateLanguage): string =>
  `${shortCount(n)} ${WORDS[language].tokens(n)}`;

/** B-614: what an ended run used, in words; "up to" when its count may include the run before (`wentOn`). */
export const usedWords = (run: CodingJobSummary, count: string, language: DateLanguage): string =>
  run.spend?.tokens && wentOn(run.jobId) ? `${WORDS[language].upTo} ${count}` : count;

/** F-250-T01: how the chat with Misato names a job: its step, or the job itself. */
export const jobAbout = (job: CodingJobSummary | null | undefined): string =>
  job ? (job.stepId ? `${job.repoId}:${job.stepId}` : job.jobId) : '';

/**
 * F-216-T17: the one short state of a job: what the history says it came to, else what its state says. A result that
 * still says running for an ended job is out of date. The list and the page of a job take the same words (`resultOf`).
 */
export function jobResultOf(job: Pick<CodingJobSummary, 'state' | 'result'>): CodingRunResult {
  if (job.result && (job.result !== 'running' || job.state === 'running')) return job.result;
  const byState: Partial<Record<CodingJobSummary['state'], CodingRunResult>> = {
    running: 'running',
    completed: 'finished',
    cancelled: 'stopped',
  };
  return byState[job.state] ?? 'failed';
}

const REVIEWS = {
  en: { COMMENTED: 'comment', APPROVED: 'approved', CHANGES_REQUESTED: 'asks for changes' },
  it: { COMMENTED: 'commento', APPROVED: 'approvata', CHANGES_REQUESTED: 'chiede modifiche' },
} as const;

/** F-216-T17: a review's state in words, not GitHub's; another state is lowercased with its underscores gone. */
export function reviewWord(state: string, language: DateLanguage): string {
  const words: Record<string, string> = REVIEWS[language];
  return words[state] ?? state.toLowerCase().replaceAll('_', ' ');
}

/** B-614: a job runs, or waits for its usage limit to go on by itself: the owner can stop either. */
export const canStop = (job: CodingJobSummary): boolean => (job.state === 'running' || !!job.goesOn) && !job.external;

/** The header's lines: who runs it and since when; then what it bills, with the count once it is known. */
export function jobLines(
  job: CodingJobSummary,
  now: number,
  language: DateLanguage,
  options: { timeZone?: string } = {},
): { who: string; cost: string } {
  const words = WORDS[language];
  const at = formatDate(job.started, language, { now: new Date(now), ...options });
  const today = formatDate(new Date(now).toISOString(), language, { now: new Date(now), ...options }).short;
  const began = `${words.started} ${at.short === today ? at.time : `${at.short} ${at.time}`}`;
  const lasted =
    job.state === 'running'
      ? words.soFar(span(now - Date.parse(job.started)))
      : job.ended
        ? words.took(span(Date.parse(job.ended) - Date.parse(job.started)))
        : '';
  const on = job.goesOn ? formatDate(job.goesOn, language, { now: new Date(now), ...options }) : undefined;
  const goesOn = on ? words.goesOn(on.short === today ? '' : on.short, on.time) : '';
  const used = job.spend?.tokens || job.tokensSoFar;
  const count = used ? usedWords(job, tokenCount(used, language), language) : '';
  const tokens = count && job.state === 'running' ? words.soFar(count) : count;
  const paid = job.external ? undefined : paidBy(job);
  const account =
    paid === 'subscription'
      ? words.subscription(job.agent === 'codex' ? 'Codex' : 'Claude')
      : paid === 'local'
        ? words.local
        : '';
  return {
    who: [job.agent, job.model, began, lasted, goesOn].filter(Boolean).join(' · '),
    cost: (paid === 'credit'
      ? [job.spend ? `$${job.spend.costUsd.toFixed(2)}` : '', tokens, words.credit]
      : [account, tokens]
    )
      .filter(Boolean)
      .join(' · '),
  };
}

/**
 * How a run is paid. NERV hands claude and codex no key (`scrubAgentEnv`), so they work on the account they are signed
 * in with: "subscription" assumes that this account is one, which NERV cannot see. It starts opencode only on a local
 * model's name (`isLocalModel`); undefined for an agent it does not know.
 */
export function paidBy(run: { agent: string; billing?: string }): 'credit' | 'subscription' | 'local' | undefined {
  if (run.billing === 'api-credit') return 'credit';
  if (run.agent === 'claude' || run.agent === 'codex') return 'subscription';
  return run.agent === 'opencode' ? 'local' : undefined;
}

const FOLDS: Record<JobRow['kind'], string> = {
  read: '{n} file letti',
  edit: '{n} file modificati',
  write: '{n} file scritti',
  search: '{n} ricerche',
  run: '{n} comandi eseguiti',
  'test-pass': '{n} giri di test superati',
  'test-fail': '{n} giri di test falliti',
  commit: '{n} commit',
  'pull-request': '{n} pull request',
  message: '{n} messaggi',
  waiting: '{n} attese',
  error: '{n} errori',
};

/** The timeline's and the ticks' words; Bricks has the English ones. */
export function timelineWords(language: DateLanguage) {
  if (language === 'en') return {};
  return {
    kinds: {
      read: 'Lettura',
      edit: 'Modifica',
      write: 'Scrittura',
      search: 'Ricerca',
      run: 'Comando',
      'test-pass': 'Test superati',
      'test-fail': 'Test falliti',
      commit: 'Commit',
      'pull-request': 'Pull request',
      thinking: 'Riflessione',
      message: 'Messaggio',
      waiting: 'In attesa di te',
      error: 'Errore',
    },
    failed: 'falliti',
    error: 'errore',
    fold: (kind: string, n: number) => (FOLDS[kind as JobRow['kind']] ?? '{n}').replace('{n}', String(n)),
    expandAll: 'Espandi tutto',
    collapseAll: 'Comprimi tutto',
    running: 'in corso',
    latest: (n: number) => (n ? `Vai all’ultima (${n} ${n === 1 ? 'nuova' : 'nuove'})` : 'Vai all’ultima'),
    added: (n: number, what: string) => (n === 1 ? what : `${n} novità: ${what}`),
    summary: (n: number, of: { readonly failed: number; readonly waiting: number; readonly running: number }) =>
      [
        `${n} ${n === 1 ? 'azione' : 'azioni'}`,
        of.failed && `${of.failed} ${of.failed === 1 ? 'non riuscita' : 'non riuscite'}`,
        of.waiting && `${of.waiting} in attesa di te`,
        of.running && `${of.running} in corso`,
      ]
        .filter(Boolean)
        .join(', '),
  };
}

/**
 * The open job that Misato's chat is about: the one the owner opened last, `chosen` in the order they did. With none of
 * those open, the first that opened by itself: the newest at page load, and one that starts later does not take over.
 */
export function jobInFocus(open: readonly string[], chosen: readonly string[]): string | undefined {
  return chosen.filter((id) => open.includes(id)).at(-1) ?? open[0];
}

/** Running jobs followed at once: each holds one of the few connections a browser opens to a server. */
const LIVE = 3;

/**
 * The jobs whose panels are open: those that were, then each new running one while there is room; a page with fewer
 * than two shows the newest ended ones too. Opening one more running job by hand folds the one opened first.
 */
export function openedJobs(
  open: readonly string[],
  jobs: readonly CodingJobSummary[],
  fresh: readonly CodingJobSummary[] = [],
): string[] {
  const running = new Set(jobs.filter((j) => j.state === 'running').map((j) => j.jobId));
  const next = open.filter((id) => jobs.some((j) => j.jobId === id));
  const live = () => next.filter((id) => running.has(id));
  const own = fresh.filter((j) => !j.external);
  for (const j of own) if (running.has(j.jobId) && live().length < LIVE) next.push(j.jobId);
  for (const j of own) if (!running.has(j.jobId) && next.length < 2) next.push(j.jobId);
  while (live().length > LIVE) next.splice(next.indexOf(live()[0]!), 1);
  return next;
}
