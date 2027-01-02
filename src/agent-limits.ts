/** What a coding agent's output says of the usage limit it stopped at. Plain TypeScript. */
import type { AgentResult } from './coding-agents.ts';
import { CodingAgentError } from './coding-agent-error.ts';
import { saysLimit } from './headless-resume.ts';

/**
 * F-090-T14: when a Claude limit in an agent's text resets: as the text says, else five hours for a usage or session
 * limit. F-272-T13: never a guess for a week's limit, nor for one that does not say which it is.
 */
export function limitResetOf(text: string): number | undefined {
  const at = /\blimit reached\|(\d{9,11})/i.exec(text);
  if (at) return Number(at[1]) * 1000;
  const fiveHours = saysLimit(text) && /\b(usage|session) limit\b/i.test(text) && !/\bweek/i.test(text);
  return fiveHours ? Date.now() + 5 * 3_600_000 : undefined;
}

/**
 * F-272-T13: a failed Claude run that says a limit and not when it resets, as the error the run ends with, so the job's
 * end reads the cause quota: from its result, or from its own words when it gave none.
 */
export function claudeLimit(
  from: string | (() => AgentResult),
  shown: (text: string) => string,
  code: number | null,
): CodingAgentError | undefined {
  const error = (words: string, spend: CodingAgentError['spend']) =>
    new CodingAgentError(`claude exit ${code}: usage limit: ${words}`, spend);
  if (typeof from === 'string') return saysLimit(from) ? error(from, { tokens: 0, costUsd: 0 }) : undefined;
  let r: AgentResult;
  try {
    r = from();
  } catch {
    return undefined; // no result: read by the exit code
  }
  if (r.ok || r.reachedLimit || r.limitResetAt !== undefined || !saysLimit(r.text)) return undefined;
  return error(shown(r.text), {
    tokens: r.tokens,
    costUsd: r.costUsd ?? 0,
    ...(r.costUsd === null ? { costUnknown: true as const } : {}),
    ...(r.usage ? { usage: r.usage } : {}),
  });
}

/** B-512-T01: the usage-limit message of a codex exec JSON stream (an `error` or `turn.failed` event), if it has one. */
export function codexLimitMessage(stdout: string): string | undefined {
  for (const line of stdout.split('\n')) {
    try {
      const event = JSON.parse(line) as { type?: unknown; message?: unknown; error?: { message?: unknown } };
      const message = event.type === 'error' ? event.message : event.type === 'turn.failed' ? event.error?.message : '';
      if (typeof message === 'string' && saysLimit(message)) return message;
    } catch {
      continue;
    }
  }
  return undefined;
}
