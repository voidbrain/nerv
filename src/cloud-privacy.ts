import { ModelError, type CloudRoute } from './model.ts';
import type { Recalled, Step, StepInput, Turn } from './misato.ts';
/**
 * F-156-T02: what may go to the cloud route, by category, as the owner allows or denies it. Everything is denied unless
 * allowed, except the owner's own question. Applied before the cloud request is built; Casper never uses the cloud.
 */
export const CLOUD_CATEGORIES = [
  'question',
  'conversation',
  'tool-results',
  'tool-results-tainted',
  'memory-facts',
  'memory-summaries',
  'grover',
] as const;
export type CloudCategory = (typeof CLOUD_CATEGORIES)[number];
export type CloudCategories = Partial<Record<CloudCategory, 'allow' | 'deny'>>;
const LABEL: Record<CloudCategory, string> = {
  question: "the owner's question",
  conversation: 'earlier messages of the conversation',
  'tool-results': 'tool results',
  'tool-results-tainted': 'tainted tool results (from untrusted sources)',
  'memory-facts': 'memory facts',
  'memory-summaries': 'memory summaries',
  grover: 'Grover data',
};
export function cloudAllows(cloud: CloudRoute | undefined, category: CloudCategory): boolean {
  return (cloud?.categories?.[category] ?? (category === 'question' ? 'allow' : 'deny')) === 'allow';
}
const tainted = (cloud: CloudRoute | undefined, item: { tainted?: boolean }) =>
  !item.tainted || cloudAllows(cloud, 'tool-results-tainted');
/** Grover data is any result of a tool on the Grover server (`grover.*`). */
function stepCategory(step: Step): CloudCategory {
  return step.tool?.startsWith('grover.') ? 'grover' : step.tainted ? 'tool-results-tainted' : 'tool-results';
}
/** The planner input with denied categories removed; refused when a denied tool result or the question is needed. */
export function cloudStepInput(input: StepInput, cloud: CloudRoute | undefined): StepInput {
  const refuse = (c: CloudCategory) => {
    throw new ModelError(
      `Cloud route refused: ${LABEL[c]} may not be sent to the cloud (nerv models cloud allow ${c}).`,
    );
  };
  if (!cloudAllows(cloud, 'question')) refuse('question');
  for (const step of input.history) {
    if (step.result === undefined) continue;
    const c = stepCategory(step);
    if (!cloudAllows(cloud, c)) refuse(c);
    if (!tainted(cloud, step)) refuse('tool-results-tainted');
  }
  const conversation = cloudAllows(cloud, 'conversation');
  if (input.clarification && !conversation) refuse('conversation');
  const memory = (input.memory ?? []).filter(
    (m: Recalled) =>
      cloudAllows(cloud, m.kind === 'summary' ? 'memory-summaries' : 'memory-facts') && tainted(cloud, m),
  );
  const context = conversation ? (input.context ?? []).filter((t: Turn) => tainted(cloud, t)) : [];
  return {
    ...input,
    memory,
    context,
    ...(cloudAllows(cloud, 'memory-summaries') ? { cloudSummaries: true } : {}),
  };
}
/** Earlier turns for a cloud consultant: none unless the conversation category is allowed. */
export function cloudTurns(turns: Turn[], cloud: CloudRoute | undefined): Turn[] {
  return cloudAllows(cloud, 'conversation') ? turns.filter((t) => tainted(cloud, t)) : [];
}
/** `nerv models cloud categories`: each category and the owner's choice. */
export function cloudCategoriesReport(cloud: CloudRoute | undefined): string {
  return CLOUD_CATEGORIES.map((c) => `${c}: ${cloudAllows(cloud, c) ? 'allow' : 'deny'} (${LABEL[c]})`).join('\n');
}
