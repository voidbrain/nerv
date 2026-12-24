/**
 * B-604: what the River's Save buttons approve, said before the press: each queue with the number of jobs it may start.
 * The queues that wait for a Save share one line; a queue whose jobs are used up has a line and a Save of its own, so a
 * Save meant for the others never gives it new ones. Plain TypeScript, for the page.
 */
import type { DateLanguage } from './dates.ts';
import type { QueueCause } from './queue-idle.ts';
import { queueName, runRows, type QueueRun } from './queue-runs.ts';

export interface SaveLine {
  /** The queues its Save approves. */
  queues: number[];
  /** Its queue used up its jobs. */
  used: boolean;
  words: string;
}

const WORDS: Record<
  DateLanguage,
  {
    jobs: (n: number | null) => string;
    waits: (list: string, many: boolean) => string;
    used: (q: string, jobs: string) => string;
  }
> = {
  en: {
    jobs: (n) => (n === null ? 'no job limit' : `${n} ${n === 1 ? 'job' : 'jobs'}`),
    waits: (list, many) =>
      many
        ? `Save approves ${list}. They start nothing until you press it, and then work with no cards.`
        : `Save approves ${list}. It starts nothing until you press it, and then works with no cards.`,
    used: (q, jobs) => `${q} has used up its jobs. Save approves it again (${jobs}).`,
  },
  it: {
    jobs: (n) => (n === null ? 'nessun limite di job' : `${n} job`),
    waits: (list, many) =>
      many
        ? `Salva approva ${list}. Finché non lo premi non avviano niente; poi lavorano senza carte.`
        : `Salva approva ${list}. Finché non lo premi non avvia niente; poi lavora senza carte.`,
    used: (q, jobs) => `${q} ha finito i suoi job. Salva la approva di nuovo (${jobs}).`,
  },
};

/** The Save lines for the queues' causes; none for a queue the settings do not have on, or before they are read. */
export function saveLines(
  settings: { queues?: number; runs?: readonly QueueRun[] },
  health: Iterable<{ queue: number; causes: readonly string[] }>,
  now: number,
  language: DateLanguage,
): SaveLine[] {
  if (settings.queues === undefined) return [];
  const w = WORDS[language];
  const on = runRows({ ...settings, runs: [...(settings.runs ?? [])] }, now)[0]!.agents;
  const jobs = (queue: number) => {
    const until = on.find((a) => a.queue === queue)?.run?.until;
    return w.jobs(until && 'steps' in until ? until.steps : null);
  };
  // Read twice below, and a Map's values can be read only once.
  const states = [...health];
  const by = (cause: QueueCause) =>
    states.filter((h) => h.causes.includes(cause) && h.queue <= settings.queues!).map((h) => h.queue);
  const waits = by('needs-save');
  const list = new Intl.ListFormat(language === 'it' ? 'it' : 'en-GB').format(
    waits.map((q) => `${queueName(q)} (${jobs(q)})`),
  );
  return [
    ...(waits.length ? [{ queues: waits, used: false, words: w.waits(list, waits.length > 1) }] : []),
    ...by('approval-limit').map((q) => ({ queues: [q], used: true, words: w.used(queueName(q), jobs(q)) })),
  ];
}
