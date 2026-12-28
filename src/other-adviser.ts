import { adviserTools, filterConsultantInput, parseAdvice } from './misato.ts';
import type { RemoteConsultant } from './runtime-approvals.ts';

/**
 * F-025-T03: another base's adviser, asked when this one has none to give: it reads only what the rules let leave.
 * F-011-T20: `keptHere` when the owner sent the question as Local, so that base is not asked at all.
 */
export async function otherAdvice(
  other: RemoteConsultant | undefined,
  chosen: string | undefined,
  input: Parameters<typeof filterConsultantInput>[0] & { bases: { id: string; name: string }[] },
  tools: { name: string; about: string }[],
  scrolls: Parameters<typeof filterConsultantInput>[1],
): Promise<{ keptHere?: true; said?: { advice: string; model: string; durationMs: number } }> {
  if (!other) return {};
  if (chosen === 'local') return { keptHere: true };
  const { bases, ...read } = input;
  const may = filterConsultantInput({ ...read, tools }, scrolls, true);
  if (!may.allowed) return {};
  const t0 = performance.now();
  const reply = await other
    .advise({
      request: may.request,
      ...(may.context.length ? { context: may.context } : {}),
      ...(bases.length ? { bases } : {}),
      ...(may.tools.length ? { tools: adviserTools(input.request, may.tools) } : {}),
    })
    .catch((): { advice: string | null; model?: string } => ({ advice: null }));
  const durationMs = Math.max(0, Math.round(performance.now() - t0));
  const advice = parseAdvice(reply.advice ?? '');
  return advice ? { said: { advice, model: reply.model ?? other.name, durationMs } } : {};
}
