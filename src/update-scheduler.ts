import { inLanguage } from './notice-italian.ts';
import type { NoticeLevel } from './notice-levels.ts';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { FailureTracker } from './failure-tracker.ts';
import { dateTimeFormat } from './dates.ts';
import { parseUpdateChannel, type UpdateAvailability, type UpdateChannel } from './update-availability.ts';
import type { NewestGreen } from './update-green.ts';
import {
  DEFAULT_UPDATE_SCHEDULE,
  isQuietHour,
  type AutoUpdateEvaluation,
  type AutoUpdatePolicy,
  type UpdateSchedule,
} from './update-policy.ts';

/**
 * F-102-T02: the scheduled automatic update with advance notice, under the owner's decision (F-102-T01): check once a
 * day, announce an available revision with its apply time, apply it at the apply hour unless the owner says "aspetta"
 * or "wait", never apply in the no-apply window, and report the result. Nothing runs while the opt-in policy is off.
 * F-110-T02: the hours and the mode (apply, or notify only) come from the saved policy's schedule, read on every tick
 * (defaults 20:00, 03:00, 08:00–23:00). Times are in the configured time zone.
 * B-526: the announced update and the day of the last check are saved, so a restart before the apply hour keeps them. At
 * the apply hour main is read again and its newest revision with a green CI is applied, PRs merged since included. An
 * apply hour missed by more than a short grace is not caught up: the update moves to the next one and the owner is told.
 */
export { isQuietHour };

export interface UpdateSchedulerSettings {
  timeZone: string;
  language: 'en' | 'it';
  target: string;
}

/** How late an update may still apply: a restart or a short sleep over the apply hour. */
const APPLY_GRACE_MS = 10 * 60_000;
const DAY_MS = 86_400_000;

const CHECK_LABEL = 'The daily update check';
export interface UpdateSchedulerDeps {
  readPolicy(): AutoUpdatePolicy;
  check(channel: UpdateChannel): Promise<UpdateAvailability>;
  evaluate(input: { target: string; channel: UpdateChannel; revision?: string }): Promise<AutoUpdateEvaluation>;
  /**
   * An owner notice: the inbox delivers it to Telegram, web push and the dashboard, once. `beforeStop` marks a notice
   * written just before the update stops NERV (F-133 review): it goes to Telegram at once instead of push first.
   */
  notify(message: string, options: { beforeStop?: boolean; level: NoticeLevel }): void | Promise<void>;
  settings(): UpdateSchedulerSettings;
  /** B-526: the newest revision of main with a green CI, newer than the installed one, or why there is none. */
  newestGreen(installed: string): Promise<NewestGreen>;
  /** B-526: where the schedule outlives a restart; absent, it lives in memory. */
  saved?: SavedUpdateScheduleStore;
  /** F-256-T18: counts the nights without an update; the words for the owner on the third (src/update-postponed.ts). */
  nights?(night: { outcome: string; reasons: readonly string[]; now: Date }): string | null;
  /** B-161-T03: the repeat-failure tracker: a check failing two days in a row tells the owner once. */
  failures?: FailureTracker;
}

export interface ScheduledUpdate {
  revision: string;
  channel: UpdateChannel;
  applyAt: string;
  /** B-526: the nights the owner's "wait" added; each allows applyAt one more day ahead. */
  waits?: number;
  /** B-526-T03: the revision installed at the announcement; another one later means a manual update ran since. */
  installed?: string;
}

/** B-526: what a restart must not lose. */
export interface SavedUpdateSchedule {
  scheduled?: ScheduledUpdate;
  lastCheckDay?: string;
}

export interface SavedUpdateScheduleStore {
  load(): SavedUpdateSchedule;
  save(state: SavedUpdateSchedule): void;
}

export const UPDATE_SCHEDULE_FILE = 'update-schedule.json';

/** The schedule in one file of the data home; a file that cannot be read as one counts as nothing announced. */
export function updateScheduleFile(path: string): SavedUpdateScheduleStore {
  return {
    load() {
      try {
        const v = JSON.parse(readFileSync(path, 'utf8')) as SavedUpdateSchedule;
        const s = v.scheduled;
        const valid = s && /^[0-9a-f]{40}$/.test(s.revision) && Number.isFinite(Date.parse(s.applyAt));
        return {
          ...(valid
            ? {
                scheduled: {
                  revision: s.revision,
                  channel: parseUpdateChannel(s.channel),
                  applyAt: s.applyAt,
                  ...(Number.isInteger(s.waits) ? { waits: s.waits } : {}),
                  ...(typeof s.installed === 'string' ? { installed: s.installed } : {}),
                },
              }
            : {}),
          ...(typeof v.lastCheckDay === 'string' ? { lastCheckDay: v.lastCheckDay } : {}),
        };
      } catch {
        return {};
      }
    },
    save(state) {
      writeFileSync(path + '.tmp', JSON.stringify(state) + '\n', { mode: 0o600 });
      renameSync(path + '.tmp', path);
    },
  };
}

export type UpdateSchedulerTick =
  | { action: 'disabled' }
  | { action: 'idle' }
  | { action: 'busy' }
  | { action: 'checked'; status: UpdateAvailability['status'] }
  | { action: 'announced'; revision: string; applyAt: string }
  | { action: 'postponed'; applyAt: string }
  | { action: 'evaluated'; evaluation: AutoUpdateEvaluation; nextApplyAt?: string };

export interface PostponeResult {
  postponed: boolean;
  reply?: string;
}

/** The wall-clock day, hour and minute of `now` in `timeZone`. */
export function localParts(now: Date, timeZone: string): { day: string; hour: number; minute: number } {
  const parts = dateTimeFormat('en-GB', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return {
    day: `${get('year')}-${get('month')}-${get('day')}`,
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

/** The instant of `hour`:00 on the local day `day` (YYYY-MM-DD) in `timeZone`. */
export function zonedTime(day: string, hour: number, timeZone: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const wanted = Date.UTC(y, m - 1, d, hour);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const local = localParts(new Date(guess), timeZone);
    const [ly, lm, ld] = local.day.split('-').map(Number) as [number, number, number];
    guess += wanted - Date.UTC(ly, lm - 1, ld, local.hour, local.minute);
  }
  return new Date(guess);
}

/** The next apply hour (03:00 unless the schedule says otherwise) in `timeZone` strictly after `from`. */
export function nextApplyWindow(from: Date, timeZone: string, applyHour = DEFAULT_UPDATE_SCHEDULE.applyHour): Date {
  const local = localParts(from, timeZone);
  let candidate = zonedTime(local.day, applyHour, timeZone);
  while (candidate.getTime() <= from.getTime()) {
    const [y, m, d] = local.day.split('-').map(Number) as [number, number, number];
    const next = new Date(Date.UTC(y, m - 1, d) + candidate.getTime() - zonedTime(local.day, 0, timeZone).getTime());
    local.day = new Date(next.getTime() + 86_400_000).toISOString().slice(0, 10);
    candidate = zonedTime(local.day, applyHour, timeZone);
  }
  return candidate;
}

/** The owner's postponement, deliberately narrow: the bare word, so "wait, what is…" still reaches Misato. */
export function isPostponeCommand(text: string): boolean {
  return /^\s*(?:aspetta|wait)\s*[.!]*\s*$/i.test(text);
}

function rev7(revision: string): string {
  return revision.slice(0, 7);
}

function when(iso: string, timeZone: string, language: 'en' | 'it'): string {
  return dateTimeFormat(language === 'it' ? 'it-IT' : 'en-GB', {
    timeZone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

export function announceText(s: ScheduledUpdate, timeZone: string, language: 'en' | 'it'): string {
  const at = when(s.applyAt, timeZone, language);
  return language === 'it'
    ? `🔄 Aggiornamento ${rev7(s.revision)} disponibile (${s.channel}). Lo applico ${at} salvo tu dica "aspetta". Entrano anche le PR unite prima di allora, se la CI è verde.`
    : `🔄 Update ${rev7(s.revision)} available (${s.channel}). Applying ${at} unless you say "wait". PRs merged before then go in too, if CI is green.`;
}

export function notifyOnlyText(s: { revision: string; channel: UpdateChannel }, language: 'en' | 'it'): string {
  return language === 'it'
    ? `🔄 Aggiornamento ${rev7(s.revision)} disponibile (${s.channel}). Solo avviso: applicalo dalla dashboard.`
    : `🔄 Update ${rev7(s.revision)} available (${s.channel}). Notify only: apply it from the dashboard.`;
}

function cancelledText(s: ScheduledUpdate, language: 'en' | 'it'): string {
  return language === 'it'
    ? `⏹ L'aggiornamento ${rev7(s.revision)} non sarà applicato automaticamente (solo avviso).`
    : `⏹ Update ${rev7(s.revision)} will not be applied automatically (notify only).`;
}

export function postponedText(s: ScheduledUpdate, timeZone: string, language: 'en' | 'it'): string {
  const at = when(s.applyAt, timeZone, language);
  return language === 'it'
    ? `⏸ Va bene, aspetto: aggiornamento ${rev7(s.revision)} rimandato a ${at}.`
    : `⏸ Alright, waiting: update ${rev7(s.revision)} postponed to ${at}.`;
}

function movedText(s: ScheduledUpdate, timeZone: string, language: 'en' | 'it'): string {
  const at = when(s.applyAt, timeZone, language);
  return language === 'it'
    ? `🔄 Aggiornamento ${rev7(s.revision)} non applicato all'ora prevista. Lo applico ${at} salvo tu dica "aspetta".`
    : `🔄 Update ${rev7(s.revision)} was not applied at its planned time. Applying ${at} unless you say "wait".`;
}

function unsavedText(s: ScheduledUpdate | undefined, reason: string, language: 'en' | 'it'): string {
  if (language === 'it')
    return `⚠️ ${s ? `Aggiornamento ${rev7(s.revision)} non applicato` : 'Aggiornamenti automatici fermi'}: l'orario degli aggiornamenti non si può salvare (${reason}). NERV riprova ogni minuto.`;
  return `⚠️ ${s ? `Update ${rev7(s.revision)} not applied` : 'Automatic updates are on hold'}: the update schedule could not be saved (${reason}). NERV tries again every minute.`;
}

function applyingText(s: ScheduledUpdate, language: 'en' | 'it'): string {
  return language === 'it'
    ? `🔄 Applico l'aggiornamento ${rev7(s.revision)} (${s.channel}) adesso: backup, prova, installazione, verifica e riavvio.`
    : `🔄 Applying update ${rev7(s.revision)} (${s.channel}) now: backup, rehearsal, install, verify and restart.`;
}

/** F-249: an update that failed, is uncertain or left NERV unhealthy is important; `started` is followed by its result. */
export function resultLevel(evaluation: AutoUpdateEvaluation): NoticeLevel {
  if (evaluation.outcome === 'uncertain' || evaluation.receipt?.health?.ok === false) return 'important';
  return evaluation.outcome === 'started' ? 'debug' : 'info';
}

export function resultText(
  evaluation: AutoUpdateEvaluation,
  s: ScheduledUpdate,
  nextApplyAt: string | undefined,
  timeZone: string,
  language: 'en' | 'it',
): string {
  const it = language === 'it';
  const rev = rev7(s.revision);
  const reasons = inLanguage(evaluation.reasons.join(' '), language);
  const recovery = evaluation.recovery.join(' ');
  const receipt = evaluation.receipt;
  const restarted = receipt?.steps.includes('restart') || receipt?.steps.includes('start');
  const health = receipt?.health;
  switch (evaluation.outcome) {
    case 'completed': {
      const parts: string[] = [];
      if (restarted) parts.push(it ? 'riavvio eseguito' : 'restarted');
      if (health) {
        if (health.ok) {
          parts.push(
            it
              ? `verifica dopo avvio OK${health.commit ? ` (${rev7(health.commit)})` : ''}`
              : `after-start health check OK${health.commit ? ` (${rev7(health.commit)})` : ''}`,
          );
        } else {
          parts.push(
            it
              ? `verifica dopo avvio fallita (${health.failures.join(', ')})`
              : `after-start health check failed (${health.failures.join(', ')})`,
          );
        }
      }
      return it
        ? `✅ Aggiornamento ${rev} applicato${parts.length ? `: ${parts.join(', ')}` : ''}.`
        : `✅ Update ${rev} applied${parts.length ? `: ${parts.join(', ')}` : ''}.`;
    }
    case 'started':
      return it
        ? `🔄 Aggiornamento ${rev} avviato: NERV si ferma, si aggiorna e riparte; il risultato arriva quando è di nuovo attivo.`
        : `🔄 Update ${rev} started: NERV stops, updates and starts again; the result follows once it is back.`;
    case 'refused': {
      const next = nextApplyAt ? when(nextApplyAt, timeZone, language) : undefined;
      return it
        ? `⛔ Aggiornamento ${rev} rinviato: ${reasons}${next ? ` Prossimo tentativo ${next}.` : ''}`
        : `⛔ Update ${rev} refused: ${reasons}${next ? ` Next try ${next}.` : ''}`;
    }
    case 'uncertain': {
      const details: string[] = [];
      if (reasons) details.push(reasons);
      if (health && !health.ok && health.failures.length) {
        details.push(
          it
            ? `Verifica dopo avvio fallita: ${health.failures.join(', ')}.`
            : `After-start health check failed: ${health.failures.join(', ')}.`,
        );
      }
      if (receipt?.restoredBackup) {
        details.push(
          it
            ? `Ripristinato backup ${rev7(receipt.restoredBackup.revision)}.`
            : `Restored backup ${rev7(receipt.restoredBackup.revision)}.`,
        );
      }
      return it
        ? `⚠️ Aggiornamento ${rev} non riuscito: ${details.join(' ')}${recovery ? ` Ripristino: ${recovery}` : ''}`
        : `⚠️ Update ${rev} failed: ${details.join(' ')}${recovery ? ` Recovery: ${recovery}` : ''}`;
    }
    default:
      return it ? `Aggiornamento ${rev} saltato: ${reasons}` : `Update ${rev} skipped: ${reasons}`;
  }
}

export class AutoUpdateScheduler {
  private scheduled: ScheduledUpdate | undefined;
  private lastCheckDay: string | undefined;
  private notified: string | undefined;
  private running = false;
  private unsavedTold = false;
  private readonly deps: UpdateSchedulerDeps;

  constructor(deps: UpdateSchedulerDeps) {
    this.deps = deps;
    const saved = deps.saved?.load();
    this.scheduled = saved?.scheduled;
    this.lastCheckDay = saved?.lastCheckDay;
  }

  /** Saved first: a schedule that could not be saved is not taken as set. */
  private keep(scheduled: ScheduledUpdate | undefined, lastCheckDay = this.lastCheckDay): void {
    this.deps.saved?.save({ ...(scheduled ? { scheduled } : {}), ...(lastCheckDay ? { lastCheckDay } : {}) });
    this.scheduled = scheduled;
    this.lastCheckDay = lastCheckDay;
  }

  /**
   * Before main is read at the check or the apply hour: a schedule that cannot be saved is told to the owner once.
   * `applying` is the update held back; at the check there is none.
   */
  private async checkSaved(language: 'en' | 'it', applying?: ScheduledUpdate): Promise<void> {
    try {
      this.keep(this.scheduled);
      this.unsavedTold = false;
    } catch (error) {
      if (!this.unsavedTold) {
        await this.deps.notify(
          unsavedText(applying, error instanceof Error ? error.message : String(error), language),
          {
            level: 'important',
          },
        );
        this.unsavedTold = true;
      }
      throw error;
    }
  }

  state(): { scheduled: ScheduledUpdate | undefined; lastCheckDay: string | undefined } {
    return { scheduled: this.scheduled ? { ...this.scheduled } : undefined, lastCheckDay: this.lastCheckDay };
  }

  /** One minute of the schedule: at most one check a day, one apply per announced revision. */
  async tick(now = new Date()): Promise<UpdateSchedulerTick> {
    if (this.running) return { action: 'busy' };
    this.running = true;
    try {
      return await this.step(now);
    } finally {
      this.running = false;
    }
  }

  /** "aspetta" / "wait": the announced update moves to the next apply hour. Undefined when the text is not that command. */
  postpone(text: string, now = new Date()): PostponeResult | undefined {
    if (!isPostponeCommand(text)) return undefined;
    if (!this.scheduled) return { postponed: false };
    const { timeZone, language } = this.deps.settings();
    const { applyHour } = this.schedule();
    const from = new Date(Math.max(now.getTime(), Date.parse(this.scheduled.applyAt)));
    const scheduled = {
      ...this.scheduled,
      applyAt: nextApplyWindow(from, timeZone, applyHour).toISOString(),
      waits: (this.scheduled.waits ?? 0) + 1,
    };
    this.keep(scheduled);
    return { postponed: true, reply: postponedText(scheduled, timeZone, language) };
  }

  private schedule(): UpdateSchedule {
    return this.deps.readPolicy().schedule ?? DEFAULT_UPDATE_SCHEDULE;
  }

  private async step(now: Date): Promise<UpdateSchedulerTick> {
    const policy = this.deps.readPolicy();
    const { timeZone, language, target } = this.deps.settings();
    // F-256-T18: a policy that allows only apps and services says nothing about NERV.
    if (!policy.enabled || policy.targets.every((t) => t.includes(':'))) {
      if (this.scheduled) this.keep(undefined);
      return { action: 'disabled' };
    }
    const schedule = policy.schedule ?? DEFAULT_UPDATE_SCHEDULE;
    const local = localParts(now, timeZone);
    if (schedule.mode === 'notify' && this.scheduled) {
      // Switched to notify only after an announcement: the announced apply is cancelled, and the owner told.
      const cancelled = this.scheduled;
      this.keep(undefined);
      this.notified = cancelled.revision;
      await this.deps.notify(cancelledText(cancelled, language), { level: 'important' });
    }
    const late = this.scheduled ? now.getTime() - Date.parse(this.scheduled.applyAt) : undefined;
    // Further ahead than an announcement and the owner's waits can put it: saved while the clock was wrong.
    const stale = late !== undefined && -late > (2 + (this.scheduled?.waits ?? 0)) * DAY_MS;
    if (this.scheduled && late !== undefined && (late >= 0 || stale)) {
      const announced = this.scheduled;
      await this.checkSaved(language, announced);
      if (stale || late > APPLY_GRACE_MS || isQuietHour(local.hour, schedule)) {
        // A window missed while the service was down is never caught up: the owner first has time to say "wait".
        const applyAt = nextApplyWindow(now, timeZone, schedule.applyHour).toISOString();
        // B-526-T03: a manual update may have run over the apply hour. A main that cannot be read does not hold the move.
        const main = await this.deps.check(announced.channel).catch(() => undefined);
        // A "wait" said while NERV reads main or writes the notice has moved the update already: it wins.
        if (this.scheduled !== announced) return { action: 'postponed', applyAt: this.scheduled.applyAt };
        if (main?.status === 'up-to-date' || main?.status === 'ahead') {
          this.keep(undefined);
          return { action: 'checked', status: main.status };
        }
        const newer =
          main?.status === 'update-available' &&
          main.availableRevision &&
          announced.installed &&
          main.installedRevision !== announced.installed
            ? { revision: main.availableRevision, installed: main.installedRevision ?? undefined }
            : undefined;
        const { waits: _, ...rest } = announced;
        const moved: ScheduledUpdate = { ...rest, ...newer, applyAt };
        await this.deps.notify((newer ? announceText : movedText)(moved, timeZone, language), { level: 'important' });
        if (this.scheduled === announced) this.keep(moved);
        return newer
          ? { action: 'announced', revision: moved.revision, applyAt: this.scheduled.applyAt }
          : { action: 'postponed', applyAt: this.scheduled.applyAt };
      }
      const refused = (revision: string, reason: string): AutoUpdateEvaluation => ({
        outcome: 'refused',
        enabled: true,
        target,
        channel: announced.channel,
        revision,
        reasons: [reason],
        recovery: [],
      });
      // B-526: main as it is now, not as it was at the check; a manual update may have installed it already.
      const main = await this.deps.check(announced.channel);
      const current = main.status === 'up-to-date' || main.status === 'ahead';
      const newest: NewestGreen =
        main.status === 'update-available' && main.installedRevision
          ? await this.deps.newestGreen(main.installedRevision)
          : { reason: main.reason ?? 'The update check could not compare this base with main.' };
      const waited = (): UpdateSchedulerTick | undefined =>
        this.scheduled && this.scheduled !== announced
          ? { action: 'postponed', applyAt: this.scheduled.applyAt }
          : undefined;
      // A "wait" said while NERV reads or writes the notice has moved the update: it wins.
      let postponed = waited();
      if (postponed) return postponed;
      if (current) {
        this.keep(undefined);
        return { action: 'checked', status: main.status };
      }
      let scheduled = announced;
      let evaluation: AutoUpdateEvaluation;
      if ('reason' in newest) evaluation = refused(announced.revision, newest.reason);
      else {
        scheduled = { ...announced, revision: newest.revision };
        // Kept until the notice is out: one that fails is tried again on the next minute, not lost.
        await this.deps.notify(applyingText(scheduled, language), { beforeStop: true, level: 'debug' });
        postponed = waited();
        if (postponed) return postponed;
        this.keep(undefined);
        try {
          evaluation = await this.deps.evaluate({ target, channel: scheduled.channel, revision: scheduled.revision });
        } catch (error) {
          evaluation = refused(scheduled.revision, error instanceof Error ? error.message : String(error));
        }
      }
      let nextApplyAt: string | undefined;
      if (evaluation.outcome === 'refused') {
        nextApplyAt = nextApplyWindow(now, timeZone, schedule.applyHour).toISOString();
        this.keep({ ...scheduled, applyAt: nextApplyAt });
      }
      await this.deps.notify(resultText(evaluation, scheduled, nextApplyAt, timeZone, language), {
        level: resultLevel(evaluation),
        ...(evaluation.outcome === 'started' ? { beforeStop: true } : {}),
      });
      const nights = this.deps.nights?.({ outcome: evaluation.outcome, reasons: evaluation.reasons, now });
      if (nights) await this.deps.notify(nights, { level: 'important' });
      return { action: 'evaluated', evaluation, ...(nextApplyAt ? { nextApplyAt } : {}) };
    }
    if (local.hour >= schedule.checkHour && this.lastCheckDay !== local.day) {
      await this.checkSaved(language);
      const channel = policy.channels[0] ?? parseUpdateChannel(undefined);
      // A failed check (network) is retried on the next minute until the day ends; a successful one is once a day.
      let availability: UpdateAvailability;
      try {
        availability = await this.deps.check(channel);
      } catch (error) {
        this.deps.failures?.failed(
          'update-check',
          local.day,
          CHECK_LABEL,
          error instanceof Error ? error.message : String(error),
          { inARow: 'two days in a row', next: 'NERV tries again in a minute.', at: now },
        );
        throw error;
      }
      this.deps.failures?.succeeded('update-check', CHECK_LABEL);
      this.keep(this.scheduled, local.day);
      if (
        schedule.mode === 'notify' &&
        availability.status === 'update-available' &&
        availability.availableRevision &&
        this.notified !== availability.availableRevision
      ) {
        this.notified = availability.availableRevision;
        await this.deps.notify(
          notifyOnlyText({ revision: availability.availableRevision, channel: availability.channel }, language),
          { level: 'important' },
        );
        return { action: 'checked', status: availability.status };
      }
      if (
        schedule.mode === 'apply' &&
        availability.status === 'update-available' &&
        availability.availableRevision &&
        this.scheduled?.revision !== availability.availableRevision
      ) {
        const next = nextApplyWindow(now, timeZone, schedule.applyHour).toISOString();
        const scheduled: ScheduledUpdate = {
          revision: availability.availableRevision,
          channel: availability.channel,
          // B-526: a newer revision never comes sooner than the night the owner's "wait" chose.
          ...(this.scheduled && this.scheduled.applyAt > next
            ? { applyAt: this.scheduled.applyAt, waits: this.scheduled.waits }
            : { applyAt: next }),
          installed: availability.installedRevision ?? undefined,
        };
        this.keep(scheduled);
        await this.deps.notify(announceText(scheduled, timeZone, language), { level: 'important' });
        return { action: 'announced', revision: scheduled.revision, applyAt: scheduled.applyAt };
      }
      return { action: 'checked', status: availability.status };
    }
    return { action: 'idle' };
  }
}

/** Runs the scheduler once a minute during `serve`; the timer never keeps the process alive. */
export function startAutoUpdateScheduler(
  deps: UpdateSchedulerDeps & { onError?: (error: unknown) => void },
  everyMs = 60_000,
): { scheduler: AutoUpdateScheduler; stop: () => void } {
  const scheduler = new AutoUpdateScheduler(deps);
  const timer = setInterval(() => {
    scheduler.tick().catch((error: unknown) => deps.onError?.(error));
  }, everyMs);
  timer.unref();
  return { scheduler, stop: () => clearInterval(timer) };
}
