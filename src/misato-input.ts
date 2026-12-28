import {
  CLOUD_WINDOW_TOKENS,
  cloudSummaries,
  OLLAMA_DEFAULT_WINDOW,
  ownSummaries,
  sizeHistory,
} from './chat-summary.ts';
import type { Ask, Models, RouteName } from './model.ts';
import type { ExistingReminder, Recalled, Step, StepInput, ToolDoc, Turn } from './misato.ts';
import type { SubjectIndexEntry } from './tool-index.ts';
import type { AppliedSkill } from './skills.ts';

/** The planner's call has two minutes in all (MODEL_TIMEOUT_MS): the summary takes a small part of them at most. */
const SUMMARY_MS = 20_000;

/** What the brain knows when it builds one planning turn. */
export interface StepContext {
  params: Record<string, unknown>;
  tools: ToolDoc[];
  subjects: SubjectIndexEntry[];
  skill?: AppliedSkill;
  timeZone: string;
  personaName: string | null;
  route: RouteName;
  models: Models;
  /** F-154-T08: the owner's subscription plans this step. */
  subscribed?: boolean;
  /** Watch work stays local and writes no summary. */
  proactive: boolean;
  /** One local-only model call, given up when `stop` fires. */
  local(ask: Pick<Ask, 'system' | 'prompt'>, stop: AbortSignal): Promise<string>;
}

/** The planner's input from the request's parameters. F-250-T02: the history is sized by the route's real window; the
    exchanges that no longer fit are summarised by a local model, not dropped. */
export async function buildStepInput(c: StepContext): Promise<StepInput> {
  const { params } = c;
  const role = { ...c.models.local, ...c.models.roles?.misato };
  const cloud = c.route === 'cloud';
  // F-011-T20: what the owner sent as Local is not told to a cloud model later, nor is a summary of it.
  // F-154-T08: nothing that another base wrote goes to the subscription; a memory summary may hold it without a mark.
  const context = (params.context as Turn[] | undefined)?.filter(
    (t) => !(cloud && t.local) && !(c.subscribed && t.peer),
  );
  const memory = (params.memory as Recalled[] | undefined)?.filter((m) => !c.subscribed || m.kind !== 'summary');
  // An answer to Misato's question carries only the exchanges of that question: all of them stay, from the first request.
  const answering = params.clarification === true;
  const stop = AbortSignal.timeout(SUMMARY_MS);
  const { historyChars, keep, summary } = await sizeHistory(
    context,
    cloud ? CLOUD_WINDOW_TOKENS : (role.numCtx ?? OLLAMA_DEFAULT_WINDOW),
    role.numPredict,
    c.proactive || answering ? undefined : (system, prompt) => c.local({ system, prompt }, stop),
    c.subscribed ? ownSummaries : cloud ? cloudSummaries : undefined,
  );
  return {
    historyChars,
    ...(summary ? { summary } : {}),
    ...(params.clarification === true ? { clarification: true } : {}),
    request: params.request as string,
    history: params.history as Step[],
    tools: c.tools,
    ...(c.subjects.length ? { subjects: c.subjects } : {}),
    // B-143: "now" is when the owner asked, so "in 2 minutes" never drifts with the time each step takes.
    now:
      typeof params.requestedAt === 'string' && Number.isFinite(Date.parse(params.requestedAt))
        ? new Date(params.requestedAt).toISOString()
        : new Date().toISOString(),
    timeZone: c.timeZone,
    ...(context ? { context: answering ? context : keep } : {}),
    ...(memory ? { memory } : {}),
    ...(Array.isArray(params.reminders) ? { reminders: params.reminders as ExistingReminder[] } : {}),
    ...(Array.isArray(params.bases) ? { bases: params.bases as { id: string; name: string }[] } : {}),
    ...(typeof params.advice === 'string' ? { advice: params.advice } : {}),
    ...(params.language === 'it' || params.language === 'en' ? { language: params.language } : {}),
    personaName: c.personaName,
    ...(c.skill ? { skill: c.skill } : {}),
  };
}
