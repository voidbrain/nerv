/** GET /api/stalls, as src/stall-notices.ts answers it. Plain, so the page reads it without the service's code. */
export interface StallsView {
  stalls: { key: string; line: string }[];
}
