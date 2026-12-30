/** F-256-T14: the types of what NERV's service and its tests take from the harness's check-rules.mjs, a copied file. */
export interface RuleAnswer {
  by?: unknown;
  check?: unknown;
  who?: unknown;
  step?: unknown;
  why?: unknown;
}
export function ruleId(rule: string): string;
export function enforced(
  root: string,
  stamp?: object,
  agentsPath?: string,
): { list: { id: string; file: string; rule: string; entry?: RuleAnswer }[] };
