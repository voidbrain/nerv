import { CLOUD_WINDOW_TOKENS, OLLAMA_DEFAULT_WINDOW, sizeHistory } from './chat-summary.ts';
import type { Ask, Models, RouteName } from './model.ts';
import type { ExistingReminder, Recalled, Step, StepInput, ToolDoc, Turn } from './misato.ts';
import type { SubjectIndexEntry } from './tool-index.ts';
import type { AppliedSkill } from './skills.ts';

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
  /** Watch work stays local and writes no summary. */
  proactive: boolean;
  /** One local-only model call. */
  local(ask: Pick<Ask, 'system' | 'prompt'>): Promise<string>;
}

/** The planner's input from the request's parameters. F-250-T02: the history is sized by the route's real window; the
    exchanges that no longer fit are summarised by a local model, not dropped. */
export async function buildStepInput(c: StepContext): Promise<StepInput> {
  const { params } = c;
  const role = { ...c.models.local, ...c.models.roles?.misato };
  const { historyChars, keep, summary } = await sizeHistory(
    params.context as Turn[] | undefined,
    c.route === 'cloud' ? CLOUD_WINDOW_TOKENS : (role.numCtx ?? OLLAMA_DEFAULT_WINDOW),
    role.numPredict,
    c.proactive ? undefined : (system, prompt) => c.local({ system, prompt }),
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
    ...(params.context ? { context: keep } : {}),
    ...(params.memory ? { memory: params.memory as Recalled[] } : {}),
    ...(Array.isArray(params.reminders) ? { reminders: params.reminders as ExistingReminder[] } : {}),
    ...(Array.isArray(params.bases) ? { bases: params.bases as { id: string; name: string }[] } : {}),
    ...(typeof params.advice === 'string' ? { advice: params.advice } : {}),
    ...(params.language === 'it' || params.language === 'en' ? { language: params.language } : {}),
    personaName: c.personaName,
    ...(c.skill ? { skill: c.skill } : {}),
  };
}
