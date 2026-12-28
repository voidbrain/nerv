/** The size of a terminal as a page sends it, in columns and rows. */
export const isSize = (cols: unknown, rows: unknown): boolean =>
  Number.isInteger(cols) &&
  Number.isInteger(rows) &&
  (cols as number) >= 2 &&
  (cols as number) <= 500 &&
  (rows as number) >= 1 &&
  (rows as number) <= 300;

export function readSize(text: string): { cols: number; rows: number } | undefined {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (Object.keys(value).length !== 2 || !isSize(value.cols, value.rows)) return undefined;
    return { cols: value.cols as number, rows: value.rows as number };
  } catch {
    return undefined;
  }
}
