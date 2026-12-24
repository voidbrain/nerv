/**
 * B-604: what the River's Save buttons approve, said before the press: each queue with the number of jobs it may start, or
 * when its run ends.
 * The queues that wait for a Save share one line; a queue whose jobs are used up has a line and a Save of its own, so a
 * Save meant for the others never gives it new ones. Plain TypeScript, for the page.
 */
import { formatDate, type DateLanguage } from './dates.ts';
import type { QueueCause } from './queue-idle.ts';
import { queueName, runRows, type QueueRun } from './queue-runs.ts';
import type { PressedSave } from './queue-setting.ts';

export interface SaveLine {
  /** The queues its Save approves, each with the approval the line was drawn from. */
  save: PressedSave[];
  /** Its queue used up its jobs. */
  used: boolean;
  words: string;
}

const WORDS: Record<
  DateLanguage,
  {
    jobs: (n: number | null) => string;
    /** `day` is null for today. */
    until: (time: string, day: string | null) => string;
    waits: (list: string, many: boolean) => string;
    used: (q: string, jobs: string) => string;
  }
> = {
  en: {
    jobs: (n) => (n === null ? 'no job limit' : `${n} ${n === 1 ? 'job' : 'jobs'}`),
    until: (time, day) => `until ${time}${day ? ` on ${day}` : ''}`,
    waits: (list, many) =>
      many
        ? `Save approves ${list}. They start nothing until you press it, and then work with no cards.`
        : `Save approves ${list}. It starts nothing until you press it, and then works with no cards.`,
    used: (q, jobs) => `${q} has used up its jobs. Save approves it again (${jobs}).`,
  },
  it: {
    jobs: (n) => (n === null ? 'nessun limite di job' : `${n} job`),
    until: (time, day) => `fino alle ${time}${day ? ` del ${day}` : ''}`,
    waits: (list, many) =>
      many
        ? `Salva approva ${list}. Finché non lo premi non avviano niente; poi lavorano senza carte.`
        : `Salva approva ${list}. Finché non lo premi non avvia niente; poi lavora senza carte.`,
    used: (q, jobs) => `${q} ha finito i suoi job. Salva la approva di nuovo (${jobs}).`,
  },
};

/** A pressed Save, as the page keeps it so that its line goes at once. */
export const saveKey = (s: PressedSave): string => `${s.queue} ${s.grant ?? ''}`;

/**
 * The Save lines for the queues' causes; none for a queue the settings do not have on or whose Save was `pressed`, or
 * before the settings are read.
 */
export function saveLines(
  settings: { queues?: number; runs?: readonly QueueRun[] },
  health: Iterable<{ queue: number; causes: readonly string[]; standing?: string | null }>,
  now: number,
  language: DateLanguage,
  pressed: ReadonlySet<string> = new Set(),
): SaveLine[] {
  if (settings.queues === undefined) return [];
  const w = WORDS[language];
  const on = runRows({ ...settings, runs: [...(settings.runs ?? [])] }, now)[0]!.agents;
  const day = (at: number) => formatDate(new Date(at).toISOString(), language);
  const allows = (queue: number) => {
    const until = on.find((a) => a.queue === queue)?.run?.until;
    if (!until || 'steps' in until) return w.jobs(until ? until.steps : null);
    const end = day(until.at);
    return w.until(end.time, end.short === day(now).short ? null : end.short);
  };
  // Read twice below, and a Map's values can be read only once.
  const states = [...health];
  const by = (cause: QueueCause) =>
    states
      .filter((h) => h.causes.includes(cause) && h.queue <= settings.queues!)
      .map((h) => ({ queue: h.queue, grant: h.standing ?? null }))
      .filter((s) => !pressed.has(saveKey(s)));
  const waits = by('needs-save');
  const list = new Intl.ListFormat(language === 'it' ? 'it' : 'en-GB').format(
    waits.map((s) => `${queueName(s.queue)} (${allows(s.queue)})`),
  );
  return [
    ...(waits.length ? [{ save: waits, used: false, words: w.waits(list, waits.length > 1) }] : []),
    ...by('approval-limit').map((s) => ({
      save: [s],
      used: true,
      words: w.used(queueName(s.queue), allows(s.queue)),
    })),
  ];
}
