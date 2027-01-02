/** F-256-T45: the types of what NERV's service takes from the harness's overlap.mjs, a copied file. */
export interface OverlapStep {
  id: string;
  title: string;
  goal?: string;
  acceptance?: string[];
  status?: string;
  relates?: { step: string; kind: string; why?: string }[];
}
export function stepText(step: OverlapStep): string;
export function neighbours<T extends OverlapStep>(
  steps: T[],
  subjects: T[],
): Map<string, { step: T; score: number }[]>;
