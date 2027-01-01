/**
 * F-256-T49: counts of one Claude conversation's log (compactions, fullness, start), never its text, and the advice to
 * start fresh with its reasons in words. A log it cannot read is `unknown`, never fine.
 */
export interface SessionFacts {
  readable: boolean;
  compactions: number;
  contextTokens: number;
  startedAt: string | null;
  startVersion: string | null;
}

export interface FreshContext {
  maxCompactions: number;
  finished: boolean;
  /** The installed Claude Code; empty when it is not known, then versions are not compared. */
  claudeVersion: string;
  changedAfterStart: string[];
}

export interface FreshAdvice {
  state: 'fine' | 'fresh' | 'unknown';
  reasons: string[];
  runningHours: number | null;
}

/** The line types of a Claude Code log; a log with none of them is in a form NERV does not know. */
const KNOWN_TYPES = new Set(['user', 'assistant', 'system', 'summary', 'attachment', 'file-history-snapshot']);

export function readSessionLog(text: string): SessionFacts {
  const facts: SessionFacts = {
    readable: false,
    compactions: 0,
    contextTokens: 0,
    startedAt: null,
    startVersion: null,
  };
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let entry: Record<string, unknown> & { message?: { usage?: Record<string, unknown> } };
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    if (typeof entry.type !== 'string' || !KNOWN_TYPES.has(entry.type)) continue;
    facts.readable = true;
    if (typeof entry.timestamp === 'string' && !facts.startedAt) facts.startedAt = entry.timestamp;
    if (typeof entry.version === 'string' && !facts.startVersion) facts.startVersion = entry.version;
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') facts.compactions += 1;
    const usage = entry.message?.usage;
    // A helper agent has a window of its own: its lines say nothing of how full this conversation is.
    if (entry.type === 'assistant' && usage && entry.isSidechain !== true) {
      facts.contextTokens =
        (Number(usage.input_tokens) || 0) +
        (Number(usage.cache_read_input_tokens) || 0) +
        (Number(usage.cache_creation_input_tokens) || 0);
    }
  }
  return facts;
}

export function adviseFresh(facts: SessionFacts, ctx: FreshContext, now: number = Date.now()): FreshAdvice {
  const reasons: string[] = [];
  if (ctx.finished) reasons.push('its task is finished');
  if (facts.readable) {
    if (facts.compactions > ctx.maxCompactions) {
      reasons.push(`it was compacted ${facts.compactions} times, over the limit of ${ctx.maxCompactions}`);
    }
    if (ctx.claudeVersion && facts.startVersion && facts.startVersion !== ctx.claudeVersion) {
      reasons.push(`Claude Code changed from ${facts.startVersion} to ${ctx.claudeVersion} after it began`);
    }
    for (const file of ctx.changedAfterStart) reasons.push(`${file} changed after it began`);
  }
  const started = facts.startedAt ? Date.parse(facts.startedAt) : NaN;
  const runningHours = Number.isNaN(started) ? null : Math.round(((now - started) / 3_600_000) * 10) / 10;
  if (reasons.length) return { state: 'fresh', reasons, runningHours };
  if (!facts.readable) return { state: 'unknown', reasons: ["NERV cannot read this conversation's log"], runningHours };
  return { state: 'fine', reasons: [], runningHours };
}
