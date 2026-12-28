import { withoutKept } from './kept-requests.ts';
import { ModelError, type CloudRoute } from './model.ts';
import { CLOUD_CATEGORIES, cloudCategoryAllowed, type CloudCategory } from './cloud-categories.ts';
export { CLOUD_CATEGORIES, type CloudCategories, type CloudCategory } from './cloud-categories.ts';
/**
 * F-156-T02: what may go to the cloud route, by category, as the owner allows or denies it. Everything is denied unless
 * allowed, except the owner's own question. Applied before the cloud request is built; Casper never uses the cloud.
 */
// Structural shapes of Misato's input, so the model settings (also built for the dashboard) never load the planner.
interface Turn {
  tainted?: boolean;
  local?: true;
}
interface Step {
  tool?: string;
  args?: Record<string, unknown>;
  result?: unknown;
  tainted?: boolean;
}
interface Recalled {
  kind?: 'summary';
  tainted: boolean;
}
interface PlannerInput<T extends Turn> {
  history: Step[];
  clarification?: boolean;
  memory?: Recalled[];
  context?: T[];
  cloudSummaries?: boolean;
}
const LABEL: Record<CloudCategory, string> = {
  question: "the owner's question",
  conversation: 'earlier messages of the conversation',
  'tool-results': 'tool results',
  'tool-results-tainted': 'tainted tool results (from untrusted sources)',
  'memory-facts': 'memory facts',
  'memory-summaries': 'memory summaries',
  grover: 'Grover data',
  reminders: 'reminders',
  code: 'code',
};
const REPORT_LABEL: Partial<Record<CloudCategory, string>> = {
  code: "a job's changes and its step's goal go to the cloud provider, secrets hidden",
};
export function cloudAllows(cloud: CloudRoute | undefined, category: CloudCategory): boolean {
  return cloudCategoryAllowed(cloud?.categories, category);
}
export function cloudRefusal(cloud: CloudRoute | undefined, category: CloudCategory = 'question'): string | undefined {
  if (cloudAllows(cloud, category)) return undefined;
  return `Cloud route refused: ${LABEL[category]} may not be sent to the cloud (nerv models cloud allow ${category}).`;
}
const tainted = (cloud: CloudRoute | undefined, item: { tainted?: boolean }) =>
  !item.tainted || cloudAllows(cloud, 'tool-results-tainted');
/** Grover data is any result of a tool on the Grover server (`grover.*`); reminders are the `reminders.*` actions. */
function stepCategory(step: Step): CloudCategory {
  if (step.tool?.startsWith('grover.')) return 'grover';
  if (step.tool?.startsWith('reminders.')) return 'reminders';
  return step.tainted ? 'tool-results-tainted' : 'tool-results';
}
/** The planner input with denied categories removed; refused when a denied tool result or the question is needed. */
export function cloudStepInput<I extends PlannerInput<Turn>>(input: I, cloud: CloudRoute | undefined): I {
  const refuse = (c: CloudCategory) => {
    throw new ModelError(cloudRefusal(cloud, c)!);
  };
  if (!cloudAllows(cloud, 'question')) refuse('question');
  for (const step of input.history) {
    if (step.result === undefined && step.args === undefined) continue;
    const c = stepCategory(step);
    if (!cloudAllows(cloud, c)) refuse(c);
    if (!tainted(cloud, step)) refuse('tool-results-tainted');
  }
  const conversation = cloudAllows(cloud, 'conversation');
  if (input.clarification && !conversation) refuse('conversation');
  const memory = (input.memory ?? []).filter(
    (m) => cloudAllows(cloud, m.kind === 'summary' ? 'memory-summaries' : 'memory-facts') && tainted(cloud, m),
  );
  const context = conversation ? (input.context ?? []).filter((t) => !t.local && tainted(cloud, t)) : [];
  const out = {
    ...input,
    history: input.history.map(withoutKept),
    memory,
    context,
    ...(cloudAllows(cloud, 'memory-summaries') ? { cloudSummaries: true } : {}),
  };
  // F-250-T02: the local summary of older exchanges is conversation too, and as tainted as the text it was written from.
  const of = out as { summary?: string | { tainted: true } };
  if (!conversation || !tainted(cloud, typeof of.summary === 'object' ? of.summary : {})) delete of.summary;
  return out;
}
/** Earlier turns for a cloud consultant: none unless the conversation category is allowed. */
export function cloudTurns<T extends Turn>(turns: T[], cloud: CloudRoute | undefined): T[] {
  return cloudAllows(cloud, 'conversation') ? turns.filter((t) => !t.local && tainted(cloud, t)) : [];
}
/** `nerv models cloud categories`: each category and the owner's choice. */
export function cloudCategoriesReport(cloud: CloudRoute | undefined): string {
  return CLOUD_CATEGORIES.map(
    (c) => `${c}: ${cloudAllows(cloud, c) ? 'allow' : 'deny'} (${REPORT_LABEL[c] ?? LABEL[c]})`,
  ).join('\n');
}
