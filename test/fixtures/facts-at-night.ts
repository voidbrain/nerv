import type { Exchange } from '../../src/instrumentality.ts';
import { RuntimeInstrumentality, type RuntimeInstrumentalityHost } from '../../src/runtime-instrumentality.ts';

/** Runs the night over these invented exchanges; the sources that the requests with its new facts were given. */
export async function proposeFactsFor(exchanges: Exchange[]): Promise<string[]> {
  const sources: string[] = [];
  let facts = 0;
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    'memory.episodes': () => [],
    'memory.exchanges': () => exchanges,
    'memory.known': () => [],
    'sorties.open': () => 'night',
    'context.intake': (p) => sources.push(String(p.source)),
  };
  const host = {
    nervous: { call: (method: string, params: Record<string, unknown>) => Promise.resolve(answers[method]?.(params)) },
    modelCall: () => Promise.resolve({ digest: { summary: 'Fixture', facts: [`Fixture fact ${++facts}`] } }),
    gate: () => Promise.resolve(),
  } as unknown as RuntimeInstrumentalityHost;
  await new RuntimeInstrumentality(host).consolidate(new Date(Date.UTC(2030, 0, 2)));
  return sources;
}
