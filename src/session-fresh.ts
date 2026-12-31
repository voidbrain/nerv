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
  claudeVersion: string;
  changedAfterStart: string[];
}

export interface FreshAdvice {
  state: 'fine' | 'fresh' | 'unknown';
  reasons: string[];
  runningHours: number | null;
}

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
    if (!entry || typeof entry !== 'object') continue;
    facts.readable = true;
    if (typeof entry.timestamp === 'string' && !facts.startedAt) facts.startedAt = entry.timestamp;
    if (typeof entry.version === 'string' && !facts.startVersion) facts.startVersion = entry.version;
    if (entry.type === 'system' && entry.subtype === 'compact_boundary') facts.compactions += 1;
    const usage = entry.message?.usage;
    if (entry.type === 'assistant' && usage) {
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
    if (facts.startVersion && facts.startVersion !== ctx.claudeVersion) {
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
