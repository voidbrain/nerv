import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isLongPrompt } from './long-prompt.ts';
import type { RouteName } from './model.ts';
import { parseRouteDecision, type RouteDecision } from './route-decision.ts';
/** Null means unavailable, including after timeout. `estimated: true` marks a sent cloud call whose usage was not reported. */
/** F-154-T08: `subscription` is the owner's own Claude subscription: it has no price, and no euro limit counts it. */
export type UsedRoute = RouteName | 'subscription';
export interface UsageObservation {
  route: UsedRoute;
  requestedModel: string;
  returnedModel: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  durationMs: number;
  outcome: 'success' | 'refused' | 'error';
  estimated?: true;
}
/** Conservative usage estimate for a cloud call that left for the provider but ended without provider-reported usage. */
export function estimatedCloudObservation(
  input: { system?: string; prompt: string },
  requestedModel: string,
  maxOutputTokens: number,
  route: RouteName = 'cloud',
): UsageObservation {
  const bytes = Buffer.byteLength((input.system ?? '') + input.prompt, 'utf8');
  return {
    route,
    requestedModel,
    returnedModel: null,
    inputTokens: Math.max(1, Math.ceil(bytes / 4)),
    outputTokens: maxOutputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    durationMs: 0,
    outcome: 'error',
    estimated: true,
  };
}
/** Failures from before a connection stood: nothing was sent, so nothing can be billed. */
const NEVER_SENT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'EHOSTDOWN',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'CERT_REVOKED',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
]);
/** The same for a TLS handshake or a certificate that failed. */
const NO_TLS = /^(?:ERR_TLS_|ERR_SSL_|UNABLE_TO_(?:VERIFY|GET)_)/;
const BEFORE_TLS = /before secure TLS connection was established/;
/** The error with its causes and, for several addresses tried, each one's error. */
function causes(error: unknown, depth = 0): Error[] {
  if (depth > 5 || !(error instanceof Error)) return [];
  const tried = error instanceof AggregateError ? (error.errors as unknown[]) : [];
  return [error, ...[error.cause, ...tried].flatMap((e) => causes(e, depth + 1))];
}
const codeOf = (e: Error): string => String((e as { code?: unknown }).code);
/**
 * Whether a failed cloud request may have been billed: `stopped` by its caller or its time limit, or its `connection`
 * broken once it could have been sent. An answer with an HTTP error is not billed.
 */
export function isEstimatedCloudError(error: unknown, stopped: boolean, connection: boolean): boolean {
  const all = causes(error);
  const connecting = (e: Error) => codeOf(e) === 'ETIMEDOUT' && (e as { syscall?: unknown }).syscall === 'connect';
  const noTls = (e: Error) => NO_TLS.test(codeOf(e)) || BEFORE_TLS.test(e.message);
  if (all.some((e) => NEVER_SENT.has(codeOf(e)) || connecting(e) || noTls(e))) return false;
  if (stopped || connection) return true;
  // An answer that is cut off, so its text cannot be read, may be billed too.
  return all.some(
    (e) =>
      e instanceof SyntaxError ||
      e.name === 'AbortError' ||
      e.name === 'TimeoutError' ||
      codeOf(e).startsWith('UND_ERR_'),
  );
}
/** Builds a usage observation from an Anthropic message reply, falling back to an estimate when token counts are missing. */
export function cloudMessageObservation(
  ask: { system?: string; prompt: string },
  requestedModel: string,
  maxOutputTokens: number,
  route: RouteName,
  message: {
    model: string;
    stop_reason?: string | null;
    usage?: {
      input_tokens?: unknown;
      output_tokens?: unknown;
      cache_read_input_tokens?: unknown;
      cache_creation_input_tokens?: unknown;
    } | null;
  },
): UsageObservation {
  const rawIn = tokenCount(message.usage?.input_tokens);
  const rawOut = tokenCount(message.usage?.output_tokens);
  const rawRead = tokenCount(message.usage?.cache_read_input_tokens);
  const rawWrite = tokenCount(message.usage?.cache_creation_input_tokens);
  const missingUsage = rawIn === null || rawOut === null;
  const fallback = missingUsage ? estimatedCloudObservation(ask, requestedModel, maxOutputTokens, route) : null;
  return {
    route,
    requestedModel,
    returnedModel: message.model.length <= 200 ? message.model : null,
    inputTokens: rawIn ?? fallback!.inputTokens,
    outputTokens: rawOut ?? fallback!.outputTokens,
    cacheReadTokens: rawRead ?? (missingUsage ? 0 : null),
    cacheWriteTokens: rawWrite ?? (missingUsage ? 0 : null),
    durationMs: 0,
    outcome: message.stop_reason === 'refusal' ? 'refused' : 'success',
    ...(missingUsage ? { estimated: true as const } : {}),
  };
}
export interface Price {
  route: RouteName;
  model: string;
  currency: string;
  source: string;
  asOf: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** The rates above 100,000 prompt tokens (isLongPrompt); a snapshot without them keeps its one set of rates. */
  long?: PriceRates;
}
type PriceRates = Pick<Price, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>;
const RATE_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const;
export interface UsageRecord {
  id: string;
  operation: string;
  started: string;
  state: 'unknown' | 'not-called' | 'finished';
  observation: UsageObservation | null;
  cost: { status: 'estimated'; amount: number; price: Price } | { status: 'unavailable' };
  /** F-158-T01: the path this call took and why, decided when the route was chosen. */
  decision?: RouteDecision;
}
export const USAGE_SCHEMA = `CREATE TABLE IF NOT EXISTS model_usage(id TEXT PRIMARY KEY, operation TEXT NOT NULL, started TEXT NOT NULL, record TEXT NOT NULL);`;
export function tokenCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
export function usageCost(o: UsageObservation | null, prices: readonly Price[]): UsageRecord['cost'] {
  if (
    !o ||
    (o.outcome === 'error' && !o.estimated) ||
    [o.inputTokens, o.outputTokens, o.cacheReadTokens, o.cacheWriteTokens].some((x) => x === null)
  )
    return { status: 'unavailable' };
  if (o.route === 'local' && o.cacheReadTokens! > o.inputTokens!) return { status: 'unavailable' };
  const model = o.returnedModel ?? (o.estimated ? o.requestedModel : null);
  const p = prices.find((p) => p.route === o.route && p.model === model);
  if (!p) return { status: 'unavailable' };
  const rate: PriceRates = p.long && isLongPrompt(o.inputTokens!, o.cacheReadTokens!, o.cacheWriteTokens!) ? p.long : p;
  const amount =
    ((o.inputTokens! - (o.route === 'local' ? o.cacheReadTokens! : 0)) * rate.input +
      o.outputTokens! * rate.output +
      o.cacheReadTokens! * rate.cacheRead +
      o.cacheWriteTokens! * rate.cacheWrite) /
    1_000_000;
  return Number.isFinite(amount) ? { status: 'estimated', amount, price: p } : { status: 'unavailable' };
}
/** The four rates are present, finite and not negative. */
function validRates(v: unknown): boolean {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return RATE_KEYS.every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]) && (r[k] as number) >= 0);
}
/** Explicit rate snapshots; never guess a price from a model family or the requested fallback model. */
export function parsePrices(value: unknown): Price[] {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Invalid model price snapshots.');
  const seen = new Set<string>();
  return value.map((v: unknown) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('Invalid model price snapshot.');
    const p = v as Record<string, unknown>;
    if (
      Object.keys(p)
        .filter((k) => k !== 'long')
        .sort()
        .join(',') !== 'asOf,cacheRead,cacheWrite,currency,input,model,output,route,source' ||
      (p.long !== undefined && !(validRates(p.long) && Object.keys(p.long as object).length === RATE_KEYS.length)) ||
      !['local', 'cloud'].includes(String(p.route)) ||
      typeof p.model !== 'string' ||
      !p.model ||
      p.model.length > 200 ||
      typeof p.currency !== 'string' ||
      !/^[A-Z]{3}$/.test(p.currency) ||
      typeof p.source !== 'string' ||
      p.source.length > 500 ||
      !/^https:\/\/[^\s]+$/.test(p.source) ||
      typeof p.asOf !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}$/.test(p.asOf) ||
      !validRates(p)
    )
      throw new Error('Invalid model price snapshot.');
    const date = new Date(p.asOf as string);
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== p.asOf)
      throw new Error('Invalid model price date.');
    const url = new URL(p.source as string);
    if (url.username || url.password || url.search || url.hash)
      throw new Error('Price source must be a public credential-free URL.');
    const key = p.route + ':' + p.model;
    if (seen.has(key)) throw new Error('Duplicate model price snapshot.');
    seen.add(key);
    return p as unknown as Price;
  });
}
/** The owner's price snapshots as they are now (B-532); none that can be read means none, and calls stay unpriced. */
export function readPrices(home: string): Price[] {
  try {
    return parsePrices(JSON.parse(readFileSync(join(home, 'model-prices.json'), 'utf8')));
  } catch {
    return [];
  }
}
export class UsageStore {
  private readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    db.exec(USAGE_SCHEMA);
  }
  begin(operation: string): string {
    if (
      ![
        'model.complete',
        'misato.step',
        'casper.verdict',
        'consultant.advise',
        'instrumentality.digest',
        'orchestration.turn',
      ].includes(operation)
    )
      throw new Error('Invalid model operation.');
    const id = randomUUID();
    const r: UsageRecord = {
      id,
      operation,
      started: new Date().toISOString(),
      state: 'unknown',
      observation: null,
      cost: { status: 'unavailable' },
    };
    this.db.prepare('INSERT INTO model_usage VALUES(?,?,?,?)').run(id, operation, r.started, JSON.stringify(r));
    return id;
  }
  finish(id: string, observation: UsageObservation | null, prices: readonly Price[] = [], decision?: unknown): void {
    const row = this.db.prepare('SELECT record FROM model_usage WHERE id=?').get(id) as { record: string } | undefined;
    if (!row) throw new Error('Unknown model call.');
    const r = JSON.parse(row.record) as UsageRecord;
    // F-158-T01: the router's decision as it was made; one that is not a valid decision is dropped.
    const decided = parseRouteDecision(decision);
    if (decided) r.decision = decided;
    r.state = observation ? 'finished' : 'not-called';
    r.observation = observation;
    r.cost = usageCost(observation, prices);
    this.db.prepare('UPDATE model_usage SET record=? WHERE id=?').run(JSON.stringify(r), id);
  }
  /** F-156: estimated cloud spend by currency since `since`; null when a finished cloud call has no cost (never guessed).
   * A call that failed without being estimated was not billed; a sent call recorded as an estimate counts toward spend. */
  cloudSpend(since: string, prices: readonly Price[] = []): Record<string, number> | null {
    const spend: Record<string, number> = {};
    for (const r of this.cloudCalls(since, prices)) {
      if (r.cost.status === 'estimated')
        spend[r.cost.price.currency] = (spend[r.cost.price.currency] ?? 0) + r.cost.amount;
      else if (r.observation!.outcome !== 'error' || r.observation!.estimated) return null;
    }
    return spend;
  }
  /** B-532-T01: the models of this month's billed cloud calls that have no price yet, so the owner can add them. */
  unpricedCloudModels(since: string, prices: readonly Price[] = []): string[] {
    const models = new Set<string>();
    for (const r of this.cloudCalls(since, prices)) {
      const o = r.observation!;
      if (r.cost.status === 'unavailable' && (o.outcome !== 'error' || o.estimated))
        models.add(o.returnedModel ?? o.requestedModel);
    }
    return [...models];
  }
  /** The month's cloud calls; one recorded without a cost is priced again with the snapshots as they are now. */
  private cloudCalls(since: string, prices: readonly Price[]): UsageRecord[] {
    const rows = this.db.prepare('SELECT record FROM model_usage WHERE started>=?').all(since) as { record: string }[];
    return rows
      .map((row) => JSON.parse(row.record) as UsageRecord)
      .filter((r) => r.observation?.route === 'cloud')
      .map((r) => (r.cost.status === 'unavailable' ? { ...r, cost: usageCost(r.observation, prices) } : r));
  }
  page(
    before = Number.MAX_SAFE_INTEGER,
    limit = 20,
  ): { items: (UsageRecord & { sequence: number })[]; next: number | null } {
    if (!Number.isSafeInteger(before) || before < 0 || !Number.isInteger(limit) || limit < 1 || limit > 20)
      throw new Error('Invalid usage page.');
    const rows = this.db
      .prepare('SELECT rowid AS sequence,record FROM model_usage WHERE rowid<? ORDER BY rowid DESC LIMIT ?')
      .all(before, limit + 1) as { sequence: number; record: string }[];
    const items = rows.slice(0, limit).map((r) => ({ ...(JSON.parse(r.record) as UsageRecord), sequence: r.sequence }));
    return { items, next: rows.length > limit ? items.at(-1)!.sequence : null };
  }
}
