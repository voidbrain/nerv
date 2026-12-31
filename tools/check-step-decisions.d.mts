/** F-256-T86: what NERV's own closing takes from check-step-decisions.mjs. */
export function decisionsIn(lines: readonly string[]): string[];
export function stepDecisions(tasks: readonly { id: string; status: string; acceptance?: string[] }[]): string[];
