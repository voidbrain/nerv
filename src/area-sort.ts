/**
 * F-198-T09 (owner 2026-12-28): the areas in one list over all macro-areas, by a number, a day or a word, in the given
 * direction. One without a value (no end, –) goes last either way; equal ones keep their order.
 */
export function sortAreas<T>(
  areas: readonly T[],
  value: (area: T) => number | string | null,
  descending: boolean,
): T[] {
  return [...areas].sort((a, b) => {
    const x = value(a),
      y = value(b);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    const by = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
    return descending ? -by : by;
  });
}
