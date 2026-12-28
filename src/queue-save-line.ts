/**
 * B-604: what the River's Save buttons approve, said before the press: each queue with the number of jobs it may start, or
 * when its run ends.
 * The queues that wait for a Save share one line, and so do those whose jobs are used up (F-185-T31): a Save meant for
 * the others never gives them new ones. Also the card of a queue Misato proposes. Plain TypeScript, for the page.
 */
import { formatDate, type DateLanguage } from './dates.ts';
import type { QueueCause } from './queue-idle.ts';
import { queueName, runRows, type QueueRun, type Runner, type RunSettings, type RunUntil } from './queue-runs.ts';
import type { PressedSave, ToldTier } from './queue-setting.ts';
import { tierPicks, tierTop } from './step-tier.ts';

export interface SaveLine {
  /** The queues its Save approves, each with the approval and the agent the line was drawn from. */
  save: PressedSave[];
  /** Its queues used up their jobs. */
  used: boolean;
  words: string;
  /** F-185-T25: said after the words: which queues a step's tier picks the model of, and up to which; '' for none. */
  tiers: string;
  /** Those queues, as the Save sends them. */
  told: ToldTier[];
}

const WORDS: Record<
  DateLanguage,
  {
    jobs: (n: number | null) => string;
    /** How many of them are left. */
    left: (n: number) => string;
    /** `day` is null for today. */
    until: (time: string, day: string | null) => string;
    waits: (list: string, many: boolean) => string;
    used: (list: string, many: boolean) => string;
    /** The queue's own cap, which counts from when it was set. */
    cap: (usd: string) => string;
    /** The daily limit of the API credit; null: not read. */
    day: (usd: string | null) => string;
    upTo: (list: string, model: string) => string;
    tiers: (list: string) => string;
  }
> = {
  en: {
    jobs: (n) => (n === null ? 'no job limit' : `${n} ${n === 1 ? 'job' : 'jobs'}, then it stops`),
    left: (n) => `Left now: ${n}.`,
    until: (time, day) => `until ${time}${day ? ` on ${day}` : ''}`,
    waits: (list, many) =>
      many
        ? `Save approves ${list}. They start nothing until you press it, and then work with no cards.`
        : `Save approves ${list}. It starts nothing until you press it, and then works with no cards.`,
    used: (list, many) =>
      many
        ? `${list} have used up their jobs. Save approves them all again.`
        : `${list} has used up its jobs. Save approves it again.`,
    cap: (usd) => `up to ${usd} in all`,
    upTo: (list, model) => `${list} up to ${model}`,
    tiers: (list) => `On the agent's default model, a step's tier picks the model: ${list}.`,
    day: (usd) =>
      usd === null
        ? 'Paid API work: daily limit not known.'
        : `Paid API work: at most ${usd} a day for all queues and lanes together, set in NERV's settings.`,
  },
  it: {
    jobs: (n) => (n === null ? 'nessun limite di job' : `${n} job, poi si ferma`),
    left: (n) => `Ne restano adesso: ${n}.`,
    until: (time, day) => `fino alle ${time}${day ? ` del ${day}` : ''}`,
    waits: (list, many) =>
      many
        ? `Salva approva ${list}. Finché non lo premi non avviano niente; poi lavorano senza carte.`
        : `Salva approva ${list}. Finché non lo premi non avvia niente; poi lavora senza carte.`,
    used: (list, many) =>
      many
        ? `${list} hanno finito i loro job. Salva le approva tutte di nuovo.`
        : `${list} ha finito i suoi job. Salva la approva di nuovo.`,
    cap: (usd) => `fino a ${usd} in tutto`,
    upTo: (list, model) => `${list} fino a ${model}`,
    tiers: (list) => `Con il modello predefinito dell'agente, il livello di un passo sceglie il modello: ${list}.`,
    day: (usd) =>
      usd === null
        ? 'Lavoro con API a pagamento: limite giornaliero non noto.'
        : `Lavoro con API a pagamento: al massimo ${usd} al giorno per tutte le code e le corsie insieme, dalle impostazioni di NERV.`,
  },
};

/** A queue's limit in words: "1 job, then it stops", "until 18:00", or that it has none. */
export function limitWords(until: RunUntil | undefined, now: number, language: DateLanguage): string {
  const w = WORDS[language];
  if (!until || 'steps' in until) return w.jobs(until ? until.steps : null);
  const day = (at: number) => formatDate(new Date(at).toISOString(), language);
  const end = day(until.at);
  return w.until(end.time, end.short === day(now).short ? null : end.short);
}

/** What stands beside Save where the owner gives a number of jobs; `left`: how many the limit in force leaves. */
export function limitNote(jobs: number, left: number | null, language: DateLanguage): string {
  const w = WORDS[language];
  if (!Number.isInteger(jobs) || jobs < 1) return '';
  return `${w.jobs(jobs)}.${left === null ? '' : ` ${w.left(left)}`}`;
}

/** F-185-T25: of these queues, those on their own agent's default: what the words beside their Save say of the tiers. */
export function toldTiers(settings: RunSettings, queues: readonly number[], now: number): ToldTier[] {
  const on = runRows(settings, now)[0]!.agents;
  return queues.flatMap((queue) => {
    const run = queue <= (settings.queues ?? 0) ? on.find((a) => a.queue === queue)?.run : null;
    const model = run?.model === 'default' ? tierTop(run.runner) : null;
    return model ? [{ queue, model }] : [];
  });
}

/** What the card binds: the queue as it will be, and as it was (`was` null: a new one, `grant` its last approval). */
export interface QueueChange {
  queue: number;
  runner: Runner;
  model: string;
  jobs?: number;
  until?: string;
  /** Its own dollar cap, which a claude-sdk queue keeps. */
  capUsd?: number;
  /** F-185-T25: on the agent's default, the strongest model a step's tier may pick. */
  told?: string;
  /** The daily limit of the API credit, for a claude-sdk queue. */
  dayUsd?: number;
  was: QueueRun | null;
  grant: string | null;
}

/** The card's words: the queue as it will be, and as it is now. */
export function queueChangeText(args: Record<string, unknown>, language: DateLanguage, now = Date.now()): string {
  const { queue, was, capUsd, dayUsd, ...to } = args as unknown as QueueChange;
  const it = language === 'it';
  const say = (runner: string, model: string, until: RunUntil | undefined) =>
    [
      runner,
      model === 'default' ? (it ? 'modello predefinito' : 'default model') : model,
      limitWords(until, now, language),
    ].join(', ');
  const until = to.jobs ? { steps: to.jobs } : to.until ? { at: Date.parse(to.until) } : undefined;
  const name = queueName(queue);
  const next = say(to.runner, to.model, until);
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const picks = (l: DateLanguage) => {
    const words = tierPicks(to.told ?? '', l);
    return `${words[0]!.toUpperCase()}${words.slice(1)}.`;
  };
  const more: [when: boolean, en: string, it: string][] = [
    [!!to.told, picks('en'), picks('it')],
    [
      to.runner !== 'opencode-local',
      'Once approved it works with no further cards.',
      'Una volta approvata lavora senza altre carte.',
    ],
    [
      to.runner === 'opencode-local',
      'Each of its batches still asks with a card of its own.',
      'Ogni suo lotto chiede ancora con una carta sua.',
    ],
    [
      !!was?.steps,
      `It takes these steps first: ${was?.steps?.join(', ')}.`,
      `Prima prende questi passi: ${was?.steps?.join(', ')}.`,
    ],
    [!!was?.verify, 'It only verifies and closes implemented steps.', 'Verifica e chiude soltanto passi implementati.'],
    [
      was?.capUsd !== undefined && capUsd === undefined,
      `Its cap of ${usd(was?.capUsd ?? 0)} ends.`,
      `Il suo tetto di ${usd(was?.capUsd ?? 0)} finisce.`,
    ],
    [
      capUsd !== undefined,
      `Its own cap: up to ${usd(capUsd ?? 0)} in all.`,
      `Il suo tetto: ${usd(capUsd ?? 0)} in tutto.`,
    ],
    [to.runner === 'claude-sdk' && capUsd === undefined, 'It has no cap of its own.', 'Non ha un tetto suo.'],
  ];
  return [
    was === null
      ? it
        ? `Aggiunge ${name}, che parte subito: ${next}.`
        : `Adds ${name}, which starts at once: ${next}.`
      : it
        ? `Cambia ${name}: ${next}. Adesso: ${say(was.runner, was.model, was.until)}.`
        : `Changes ${name}: ${next}. Now: ${say(was.runner, was.model, was.until)}.`,
    ...more.filter(([when]) => when).map(([, en, ital]) => (it ? ital : en)),
    ...(to.runner === 'claude-sdk' ? [WORDS[language].day(dayUsd === undefined ? null : usd(dayUsd))] : []),
    it
      ? 'Si approva solo sulla pagina o sul telefono, come il suo Salva; un numero di job conta da allora.'
      : 'Only the page or the phone approves it, as its Save; a number of jobs counts from then.',
  ].join(' ');
}

/** A pressed Save, as the page keeps it so that its line goes at once. */
export const saveKey = (s: Pick<PressedSave, 'queue' | 'grant'>): string => `${s.queue} ${s.grant ?? ''}`;

/**
 * The Save lines for the queues' causes; none for a queue the settings do not have on or whose Save was `pressed`, or
 * before the settings are read. `credit` is the API credit's daily limit in force, null when not read: NERV's setting,
 * shared by every paid queue and lane and not part of what a press approves, so the line says it once and apart.
 */
export function saveLines(
  settings: { queues?: number; runs?: readonly QueueRun[] },
  health: Iterable<{ queue: number; causes: readonly string[]; standing?: string | null; agent?: Runner }>,
  now: number,
  language: DateLanguage,
  credit: { dayUsd: number } | null,
  pressed: ReadonlySet<string> = new Set(),
): SaveLine[] {
  if (settings.queues === undefined) return [];
  const w = WORDS[language];
  const on = runRows({ ...settings, runs: [...(settings.runs ?? [])] }, now)[0]!.agents;
  const runOf = (queue: number) => on.find((a) => a.queue === queue)?.run ?? null;
  const usd = (n: number) => `$${n.toFixed(2)}`;
  const allows = (queue: number) => {
    const run = runOf(queue);
    return [limitWords(run?.until, now, language), ...(run?.capUsd === undefined ? [] : [w.cap(usd(run.capUsd))])].join(
      ', ',
    );
  };
  // Read twice below, and a Map's values can be read only once.
  const states = [...health];
  const by = (cause: QueueCause) =>
    states
      .filter((h) => h.causes.includes(cause) && h.queue <= settings.queues!)
      // A queue with no run of its own has the agent NERV's pass read for it.
      .map((h) => ({ queue: h.queue, grant: h.standing ?? null, agent: runOf(h.queue)?.runner ?? h.agent ?? null }))
      .filter((s) => !pressed.has(saveKey(s)));
  const names = new Intl.ListFormat(language === 'it' ? 'it' : 'en-GB');
  const tiersOf = (save: PressedSave[]): Pick<SaveLine, 'tiers' | 'told'> => {
    const told = toldTiers(
      settings,
      save.map((s) => s.queue),
      now,
    );
    const each = [...new Set(told.map((t) => t.model))].map((model) =>
      w.upTo(names.format(told.filter((t) => t.model === model).map((t) => queueName(t.queue))), model),
    );
    return { told, tiers: each.length ? w.tiers(each.join(', ')) : '' };
  };
  // Only claude-sdk spends API credit.
  const line = (save: PressedSave[], used: boolean, words: string): SaveLine => ({
    save,
    used,
    ...tiersOf(save),
    words: save.some((s) => s.agent === 'claude-sdk') ? `${words} ${w.day(credit && usd(credit.dayUsd))}` : words,
  });
  const list = (save: PressedSave[]) => names.format(save.map((s) => `${queueName(s.queue)} (${allows(s.queue)})`));
  const [waits, used] = [by('needs-save'), by('approval-limit')];
  return [
    ...(waits.length ? [line(waits, false, w.waits(list(waits), waits.length > 1))] : []),
    ...(used.length ? [line(used, true, w.used(list(used), used.length > 1))] : []),
  ];
}
