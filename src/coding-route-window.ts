import { CODING_AGENTS, type CodingJobAgent } from './coding-agents.ts';

/**
 * F-128-T04: where a coding route's context window comes from (owner, 2026-12-15: "c"): the config.json value for the
 * agent and model when set (`codingContextWindows.<agent>.<model>`, `default` for a job with no model), else the
 * model's reported length: Ollama /api/show for a local model, a fixed known window for claude and codex.
 */
export type CodingContextWindows = Partial<Record<CodingJobAgent, Record<string, number>>>;

/** The input windows of the hosted agents' models: Claude's standard 200K, the Codex models' 272K input. */
export const KNOWN_CODING_WINDOWS = { claude: 200_000, 'claude-sdk': 200_000, codex: 272_000 } as const;

export interface CodingWindowSources {
  configured?: CodingContextWindows;
  /** The local Ollama route's base URL (config models.local.baseUrl); a trailing /v1 is dropped. */
  ollamaUrl?: string;
  fetch?: typeof fetch;
}

/** The window a coding job on this agent and model is admitted against; undefined when no source knows it. */
export async function codingContextWindow(
  agent: CodingJobAgent,
  model: string | undefined,
  sources: CodingWindowSources,
): Promise<number | undefined> {
  const configured = sources.configured?.[agent]?.[model ?? 'default'];
  if (configured !== undefined) return configured;
  if (agent !== 'opencode') return KNOWN_CODING_WINDOWS[agent];
  if (!model || !sources.ollamaUrl) return undefined;
  const root = sources.ollamaUrl.replace(/\/+$/, '').replace(/\/v1$/i, '');
  try {
    const res = await (sources.fetch ?? fetch)(`${root}/api/show`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (!res.ok) return undefined;
    const info = ((await res.json()) as { model_info?: Record<string, unknown> }).model_info ?? {};
    const length = info[`${String(info['general.architecture'])}.context_length`];
    return typeof length === 'number' && Number.isInteger(length) && length > 0 ? length : undefined;
  } catch {
    return undefined;
  }
}

/** Validates config.json `codingContextWindows`: agent → model (or `default`) → a positive whole number of tokens. */
export function validateCodingContextWindows(raw: unknown): CodingContextWindows {
  const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const ok =
    isRecord(raw) &&
    Object.entries(raw).every(
      ([agent, models]) =>
        (CODING_AGENTS as readonly string[]).includes(agent) &&
        isRecord(models) &&
        Object.values(models).every((n) => typeof n === 'number' && Number.isInteger(n) && n > 0),
    );
  if (!ok)
    throw new Error(
      `Invalid codingContextWindows: {"<agent>": {"<model or default>": tokens}} with agents ${CODING_AGENTS.join(', ')} and positive whole numbers.`,
    );
  return structuredClone(raw) as CodingContextWindows;
}
