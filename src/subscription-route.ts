import type { Lang } from './lang.ts';
import type { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import {
  SubscriptionError,
  type ClaudeSubscription,
  type SubscriptionReply,
  type SubscriptionTrouble,
} from './claude-subscription.ts';
import { nearWhen } from './dates.ts';
import { effortFor, MODEL_TIMEOUT_MS, ModelError, type Models } from './model.ts';
import type { UsageObservation } from './model-usage.ts';
import { misatoModel, subscriptionState } from './subscription-config.ts';
import type { ThinkingRegistry, ThinkingStart } from './thinking.ts';
import { readAllowances, workUsageStore, type AllowanceSnapshot } from './usage-allowance.ts';
import { sessionLimits, shortWindowUse } from './window-hold.ts';

/**
 * F-154-T08: one step of Misato by the owner's own Claude subscription: when it may be asked, and what the owner reads when it
 * may not or did not answer. It never answers by another route instead. The data categories are checked by the caller.
 */
type Why = SubscriptionTrouble | 'off' | 'peer' | 'windows';

const WORDS: Record<Why, Record<Lang, string>> = {
  windows: {
    it: 'Il tuo abbonamento Claude non è disponibile su Windows.',
    en: 'Your Claude subscription is not available on Windows.',
  },
  off: {
    it: 'Il tuo abbonamento Claude è spento in NERV.',
    en: 'Your Claude subscription is off in NERV.',
  },
  peer: {
    it: 'Il tuo abbonamento Claude vale solo per le domande fatte su questa base.',
    en: 'Your Claude subscription is only for questions asked on this base.',
  },
  missing: {
    it: 'Su questo computer non trovo il programma Claude Code.',
    en: 'I cannot find the Claude Code program on this computer.',
  },
  'signed-out': {
    it: 'Claude Code non è collegato al tuo abbonamento. Apri il Terminale, scrivi claude e accedi.',
    en: 'Claude Code is not signed in to your subscription. Open Terminal, type claude and sign in.',
  },
  limit: {
    it: 'Il tuo abbonamento Claude è al limite.',
    en: 'Your Claude subscription is at its limit.',
  },
  'paid-extra': {
    it: 'Il tuo abbonamento Claude è al limite: andare avanti costerebbe un extra.',
    en: 'Your Claude subscription is at its limit: going on would cost extra.',
  },
  'not-clean': {
    it: 'Claude Code non si è avviato nel modo sicuro che NERV chiede, quindi non gli ho mandato la domanda.',
    en: 'Claude Code did not start in the safe way that NERV asks for, so I did not send it the question.',
  },
  outdated: {
    it: 'Claude Code su questo computer è troppo vecchio. Aggiornalo.',
    en: 'Claude Code on this computer is too old. Update it.',
  },
  stopped: {
    it: 'Claude Code si è fermato due volte. Riprova tra poco.',
    en: 'Claude Code stopped twice. Try again soon.',
  },
  slow: {
    it: 'Claude Code non ha risposto in tempo. Riprova tra poco.',
    en: 'Claude Code did not answer in time. Try again soon.',
  },
  failed: {
    it: 'Claude Code non ha dato una risposta. Riprova tra poco.',
    en: 'Claude Code gave no answer. Try again soon.',
  },
};

export function subscriptionWhy(
  why: Why,
  lang: Lang,
  at: { until?: number | undefined; timeZone: string; now: number },
) {
  const said = WORDS[why][lang];
  if (at.until === undefined || at.until <= at.now) return said;
  const when = nearWhen(at.until, at.now, lang, { timeZone: at.timeZone });
  return `${said} ${lang === 'it' ? 'Si rinnova' : 'It renews'}: ${when}.`;
}

/**
 * Nothing new from 90% of the five hours, as for the queues (`shortWindowUse`). The week holds the queues at 90% too, but the
 * owner's questions only when it is used up, so none goes into paid extra use. A window with no reading does not hold: the program says its own limit.
 */
export function subscriptionHeld(readings: readonly AllowanceSnapshot[], now: number): { until: number } | undefined {
  const use = shortWindowUse('claude', readings, now);
  if (use.state === 'held') return { until: Date.parse(use.until) };
  const week = sessionLimits(readings, now).find((l) => l.provider === 'claude' && l.window === 'week');
  return week?.percent != null && week.percent >= 100 ? { until: Date.parse(week.resetsAt!) } : undefined;
}

function claudeReadings(): AllowanceSnapshot[] {
  try {
    return readAllowances(workUsageStore());
  } catch {
    return []; // no store yet: nothing was read
  }
}

export interface SubscriptionAsk {
  ask: { system?: string; prompt: string };
  models: Models;
  home: string;
  language: Lang;
  timeZone: string;
  timeoutMs: number;
  /** Another base sent this request. */
  peer: boolean;
  signal?: AbortSignal | undefined;
  /** For tests. */
  readings?: () => AllowanceSnapshot[];
  on?: NodeJS.Platform;
}

/** One answer, or a ModelError in the owner's language. */
export async function askSubscription(
  program: ClaudeSubscription,
  c: SubscriptionAsk,
  /** Gets what the call used. */
  seen?: { observation: UsageObservation | null },
): Promise<SubscriptionReply> {
  const refuse = (why: Why, until?: number) =>
    new ModelError(subscriptionWhy(why, c.language, { until, timeZone: c.timeZone, now: Date.now() }));
  if (c.peer) throw refuse('peer');
  if (subscriptionState(c.models, c.on).notHere) throw refuse('windows');
  if (!c.models.subscription?.enabled) throw refuse('off');
  const held = subscriptionHeld((c.readings ?? claudeReadings)(), Date.now());
  if (held) throw refuse('limit', held.until);
  const model = misatoModel(c.models, 'subscription')!;
  const own = c.models.roles?.misato;
  const effort = effortFor(model, own?.route === 'subscription' ? own.effort : undefined) ?? undefined;
  const started = performance.now();
  const call: UsageObservation = {
    route: 'subscription',
    requestedModel: model,
    returnedModel: null,
    inputTokens: null,
    outputTokens: null,
    cacheReadTokens: null,
    cacheWriteTokens: null,
    durationMs: 0,
    outcome: 'error',
  };
  const took = () => Math.max(0, Math.round(performance.now() - started));
  try {
    const reply = await program.ask(
      c.ask,
      { folder: join(c.home, 'claude-subscription'), model, effort },
      { timeoutMs: c.timeoutMs, signal: c.signal },
    );
    const { text: _text, model: returnedModel, ...tokens } = reply;
    if (seen) seen.observation = { ...call, ...tokens, returnedModel, outcome: 'success', durationMs: took() };
    return reply;
  } catch (e) {
    if (seen) seen.observation = { ...call, durationMs: took() };
    throw e instanceof SubscriptionError ? refuse(e.trouble, e.until) : e;
  }
}

/** What the brain keeps of a call in flight, and who it thinks for. */
interface Seat {
  accounting: AsyncLocalStorage<{ observation: UsageObservation | null; call?: { id: string; signal: AbortSignal } }>;
  thinkingFor: AsyncLocalStorage<Omit<ThinkingStart, 'model'>>;
  thinking: ThinkingRegistry;
  changed: () => void;
}

/** The brain's own call of the subscription: it can be stopped, and the page shows who is thinking meanwhile. */
export function subscriptionSeat(
  program: ClaudeSubscription,
  settings: () => Pick<SubscriptionAsk, 'models' | 'home' | 'language' | 'timeZone'>,
  seat: Seat,
) {
  /** `asked`: the step's own parameters, which say whether another base asks and in which language. */
  return async (ask: SubscriptionAsk['ask'], asked: Record<string, unknown> = {}): Promise<SubscriptionReply> => {
    const active = seat.accounting.getStore();
    const who = seat.thinkingFor.getStore();
    const mark = who && seat.thinking.begin({ ...who, model: 'Claude' });
    seat.changed();
    if (active?.call && process.connected) process.send?.({ nerv: 'began', id: active.call.id });
    const language = asked.language === 'it' || asked.language === 'en' ? { language: asked.language as Lang } : {};
    const at = {
      ...language,
      peer: asked.peer === true,
      timeoutMs: MODEL_TIMEOUT_MS - 5000,
      signal: active?.call?.signal,
    };
    try {
      return await askSubscription(program, { ask, ...settings(), ...at }, active);
    } finally {
      mark?.end();
      seat.changed();
    }
  };
}
