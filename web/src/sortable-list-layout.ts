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

/**
 * B-197: how far each other row moves while `dragged` is held over position `to` (an index among the other rows):
 * the rows between its slot and `to` shift by its height to open the gap where it will land.
 */
export function gapShifts(ids: readonly string[], dragged: string, to: number, height: number): Record<string, number> {
  const from = ids.indexOf(dragged);
  const shifts: Record<string, number> = {};
  ids
    .filter((id) => id !== dragged)
    .forEach((id, k) => {
      const was = k < from ? k : k + 1;
      const now = k < to ? k : k + 1;
      shifts[id] = (now - was) * height;
    });
  return shifts;
}

/** A row's place in the list's layout, unmoved by any drag transform, relative to the list's top. */
export interface SlotBox {
  top: number;
  bottom: number;
}

/**
 * B-206: the insertion index among the other rows for a pointer at `y` (relative to the list's top), from their
 * layout boxes measured once when the drag starts, so a row still sliding never moves the boundary back.
 */
export function dropSlot(others: readonly SlotBox[], y: number): number {
  const i = others.findIndex((b) => y < (b.top + b.bottom) / 2);
  return i === -1 ? others.length : i;
}

/**
 * B-206: where the dragged row lands, relative to the list's top: the top of the row it goes before when it moves up,
 * else just under the row it goes after once that row slid up by the dragged row's height.
 */
export function landingTop(
  others: readonly SlotBox[],
  from: number,
  to: number,
  draggedTop: number,
  draggedHeight: number,
): number {
  if (to === from) return draggedTop;
  if (to < from) return others[to]!.top;
  return others[to - 1]!.bottom - draggedHeight;
}
