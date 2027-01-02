/** F-256-T14: the types of what NERV's service and its tests take from the harness's procedures.mjs, a copied file. */
import type { RuleAnswer } from './check-rules.mjs';
export function instructionId(text: string): string;
export function procedureAnswers(
  root: string,
  pages: readonly string[],
  /** `has`: whether the project has a tool, for a reader that holds its pages in another folder. */
  options?: { has?: (tool: string) => boolean },
): {
  /** `away`: the harness's answer names a tool the project does not have, so nothing checks it here. */
  list: { id: string; file: string; line: number; text: string; entry?: RuleAnswer; away?: true }[];
};
