/**
 * F-150: the pure helpers of the mirrored bricks sortable list (`bx-sortable-list`, bricks 0.6.0, tag v0.6.0),
 * beside the component as `work-graph-layout.ts` is beside `work-graph.ts`, so node tests run them without Angular.
 */

/** The ids with the item at `from` moved to `to` (clamped); the same array when nothing moves (bricks contract). */
export function moveItem(ids: readonly string[], from: number, to: number): readonly string[] {
  if (from < 0 || from >= ids.length) return ids;
  const target = Math.max(0, Math.min(ids.length - 1, to));
  if (target === from) return ids;
  const next = [...ids];
  const [id] = next.splice(from, 1);
  next.splice(target, 0, id!);
  return next;
}

/** Fills `{name}` placeholders of an announcement template; an unknown placeholder is left as it is. */
export function fillTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => (key in vars ? String(vars[key]) : match));
}
