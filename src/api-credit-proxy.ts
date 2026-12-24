import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';

/**
 * F-213-T02 (review of #1587): the owner's Console API key stays in NERV's process. Each claude-sdk job gets a random
 * token that works only through this proxy on 127.0.0.1 and only while the job runs; the proxy swaps in the real key,
 * forwards the Messages endpoints only and counts each job's tokens and cost from the responses. The agent, its CLI and
 * their tools never see the real key.
 *
 * B-603: before a paid request is sent, the most it can cost is reserved in the job's budget, beside what the job spent
 * and what its running requests may still cost; one that does not fit is not sent and says why. Its answer settles the
 * reservation to the real cost. An answer without a whole count (cut short, no usage) keeps all of it.
 */

/** Dollars per million tokens. Sonnet 5.5 and Haiku 5.5 (Haiku above 100K input tokens: its long-prompt rate). */
const PRICES: Record<
  string,
  { input: number; output: number; cacheRead: number; longInput?: number; longOutput?: number }
> = {
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, longInput: 0.5, longOutput: 2.5 },
};
/** A cache write costs 1.25 times the input rate (5-minute cache) and 2 times for the 1-hour cache. */
const CACHE_WRITE = 1.25;
const CACHE_WRITE_1H = 2;
const PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens']);
const MAX_BODY = 32 * 1024 * 1024;
/** The only request headers passed to the API; the key is added by the proxy. */
const FORWARD = ['content-type', 'accept', 'anthropic-version', 'anthropic-beta', 'user-agent'];

export interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number };
}

const isCount = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** One response's tokens and cost; a model without a price here is never forwarded. */
export function costOf(model: string, u: Usage): { tokens: number; costUsd: number } {
  const p = PRICES[model]!;
  const input = n(u.input_tokens);
  const output = n(u.output_tokens);
  const read = n(u.cache_read_input_tokens);
  const written = n(u.cache_creation_input_tokens);
  const written1h = Math.min(written, n(u.cache_creation?.ephemeral_1h_input_tokens));
  const long = p.longInput !== undefined && input + read + written > 100_000;
  const inRate = long ? p.longInput! : p.input;
  const outRate = long ? p.longOutput! : p.output;
  const usd =
    input * inRate +
    output * outRate +
    read * (long ? p.cacheRead * (p.longInput! / p.input) : p.cacheRead) +
    (written - written1h) * inRate * CACHE_WRITE +
    written1h * inRate * CACHE_WRITE_1H;
  return { tokens: input + output + read + written, costUsd: usd / 1e6 };
}

type Body = Record<string, unknown> & { model: string };
/** The most a job's model writes when the request names no limit. */
const MAX_OUTPUT = 128_000;
/** What the API adds to a prompt for tools, and the difference it allows between its token count and its bill. */
const PROMPT_SLACK = 2_000;
const COUNT_MARGIN = 1.05;
/** The fields of a request its free token count takes (docs: token counting). */
const COUNTED = ['model', 'messages', 'system', 'tools', 'tool_choice', 'thinking', 'output_config'];
/** Tools the job runs itself; the API's own tools have fees or fetch more input. */
const OWN_TOOL = /^(custom|(bash|text_editor|memory)_\d+)$/;

/** Why a request's cost has no upper limit here: fees or rates that are not in PRICES. */
function unpriced(body: Body): string | undefined {
  const list = (v: unknown) => (Array.isArray(v) ? (v as { type?: unknown }[]) : []);
  const tool = list(body.tools).find((t) => t?.type !== undefined && !OWN_TOOL.test(String(t.type)));
  if (tool) return `the tool ${String(tool.type)}`;
  if (list(body.mcp_servers).length) return 'mcp_servers';
  if (body.fallbacks !== undefined) return 'fallbacks';
  if (body.speed !== undefined && body.speed !== 'standard') return 'speed';
  if (body.inference_geo !== undefined && body.inference_geo !== 'global') return 'inference_geo';
  const edits = list((body.context_management as { edits?: unknown } | undefined)?.edits);
  if (edits.some((e) => String(e?.type).startsWith('compact'))) return 'compaction';
  return undefined;
}

/** The most a request can cost with `input` tokens: all of them written to the cache, and its largest answer. */
function mostCost(body: Body, text: string, input: number): number {
  const output = typeof body.max_tokens === 'number' && body.max_tokens > 0 ? body.max_tokens : MAX_OUTPUT;
  return costOf(body.model, {
    cache_creation_input_tokens: input,
    ...(/"ttl":"1h"/.test(text) ? { cache_creation: { ephemeral_1h_input_tokens: input } } : {}),
    output_tokens: output,
  }).costUsd;
}

/**
 * The largest answer the CLI may ask for: a quarter of the job's budget, between 8,000 and 64,000 tokens. Its own limit
 * (128,000, $1.28 on Sonnet) would be reserved for each request and fits in no $1 job.
 */
export const answerLimit = (model: string, budgetUsd: number) =>
  Math.min(64_000, Math.max(8_000, Math.floor((budgetUsd / 4 / PRICES[model]!.output) * 1e6)));

const usd = (v: number) => `$${v.toFixed(2)}`;

/** Asked before a request is sent (`needUsd`, the most it can cost) and before its cost is counted (`needUsd` 0). */
export type CreditDay = (job: {
  /** Spent, with the most of the answers whose count is not whole. */
  spentUsd: number;
  countedUsd: number;
  /** The most the running requests can cost; the one being counted is still among them. */
  heldUsd: number;
  needUsd: number;
}) => { budgetUsd: number } | { refused: string };

export interface CreditGrant {
  baseUrl: string;
  token: string;
  /** B-387 review: `cut` when a reply ended before its last event (a hang-up, a dropped stream): its count is short. */
  usage(): { tokens: number; costUsd: number; cut?: boolean; refused?: CreditRefusal };
  /** B-387: resolves once no request of the job is in flight, so its usage includes every request it made. */
  idle(): Promise<void>;
  revoke(): void;
}

/** B-603: the last request that did not fit: in the job's budget (`byJob`) or in the day's. */
export interface CreditRefusal {
  why: string;
  byJob: boolean;
}

interface Job {
  budgetUsd: number;
  tokens: number;
  costUsd: number;
  /** The most the running requests can cost. */
  heldUsd: number;
  /** What answers without a whole count may have cost beyond it. */
  unknownUsd: number;
  day: CreditDay | undefined;
  refused?: CreditRefusal;
  ended: boolean;
  inflight: number;
  idle: (() => void)[];
  cut: boolean;
}

const refuse = (res: ServerResponse, status: number, message: string) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `NERV: ${message}` } }));
};

export class ApiCreditProxy {
  private readonly jobs = new Map<string, Job>();
  private server: Server | undefined;
  private listening: Promise<number> | undefined;
  /** The real key, read where it is kept each time it is needed; never handed to a job. */
  readonly key: () => string | undefined;
  private readonly upstream: string;

  constructor(options: { key: () => string | undefined; upstream?: string }) {
    this.key = options.key;
    this.upstream = options.upstream ?? 'https://api.anthropic.com';
  }

  /** A token for one job, whose requests together never cost more than `budgetUsd`; `day` holds them to the day's cap. */
  async grant(budgetUsd: number, day?: CreditDay): Promise<CreditGrant> {
    const port = await this.listen();
    const token = `nerv-job-${randomBytes(32).toString('base64url')}`;
    const job: Job = {
      budgetUsd,
      tokens: 0,
      costUsd: 0,
      heldUsd: 0,
      unknownUsd: 0,
      day,
      ended: false,
      inflight: 0,
      idle: [],
      cut: false,
    };
    this.jobs.set(token, job);
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      token,
      usage: () => ({
        tokens: job.tokens,
        costUsd: Math.round(job.costUsd * 1e6) / 1e6,
        ...(job.cut ? { cut: true } : {}),
        ...(job.refused ? { refused: job.refused } : {}),
      }),
      idle: () => (job.inflight ? new Promise<void>((done) => job.idle.push(done)) : Promise.resolve()),
      revoke: () => {
        job.ended = true;
        this.jobs.delete(token);
      },
    };
  }

  close(): void {
    this.server?.close();
    this.server?.closeAllConnections();
  }

  private listen(): Promise<number> {
    this.listening ??= new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch(() => {
          if (!res.headersSent) refuse(res, 502, 'the API could not be reached.');
          else res.destroy();
        });
      });
      server.on('error', reject);
      // Loopback only, a port the system picks; the service does not stay up for it.
      server.listen(0, '127.0.0.1', () => {
        server.unref();
        resolve((server.address() as AddressInfo).port);
      });
      this.server = server;
    });
    return this.listening;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'POST' || !PATHS.has(url.pathname)) return refuse(res, 404, 'only the Messages API is open.');
    const header = req.headers['x-api-key'] ?? req.headers.authorization?.replace(/^Bearer /, '');
    const job = typeof header === 'string' ? this.jobs.get(header) : undefined;
    if (!job) return refuse(res, 401, 'this token is not a running job.');
    job.inflight++;
    try {
      await this.forward(req, res, url, job);
    } finally {
      // Counted in forward's own finally, before this: a job that waits for idle sees every request's cost.
      if (--job.inflight === 0) for (const done of job.idle.splice(0)) done();
    }
  }

  private async forward(req: IncomingMessage, res: ServerResponse, url: URL, job: Job): Promise<void> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_BODY) return refuse(res, 413, 'the request is too large.');
      chunks.push(chunk);
    }
    const raw = Buffer.concat(chunks);
    let body: Body;
    try {
      body = JSON.parse(raw.toString('utf8')) as Body;
    } catch {
      return refuse(res, 400, 'the request is not JSON.');
    }
    const model: unknown = body?.model;
    if (typeof model !== 'string' || !Object.hasOwn(PRICES, model))
      return refuse(res, 400, `a job runs on ${Object.keys(PRICES).join(' or ')} only.`);
    const free = url.pathname !== '/v1/messages';
    const extra = free ? undefined : unpriced(body);
    if (extra) return refuse(res, 400, `the request was not sent: ${extra} cannot be priced.`);
    const key = this.key();
    if (!key) return refuse(res, 401, 'no API-credit key: run nerv job key.');
    const headers: Record<string, string> = { 'x-api-key': key };
    for (const name of FORWARD) {
      const value = req.headers[name];
      if (typeof value === 'string') headers[name] = value;
    }
    // The upstream call stops when the job hangs up, so a cancelled job stops generating; a redirect is never followed
    // (fetch would resend x-api-key to the new host).
    const hangUp = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) hangUp.abort();
    });
    let most = 0;
    if (!free) {
      const text = JSON.stringify(body);
      // A token has at least one byte, but a picture or a file can have more tokens than bytes.
      const sized = !/"type":"(image|document)"/.test(text);
      most = sized ? mostCost(body, text, raw.length + PROMPT_SLACK) : Infinity;
      if (!fits(job, most)) {
        const answer = mostCost(body, text, 0);
        // Counting helps only when the largest answer fits by itself.
        if (fits(job, answer)) {
          const input = await this.countInput(body, headers, hangUp.signal);
          if (input !== undefined) most = mostCost(body, text, Math.ceil(input * COUNT_MARGIN) + PROMPT_SLACK);
          else if (!sized) return refuse(res, 400, 'the request was not sent: its pictures or files cannot be priced.');
        } else if (!sized) most = answer;
      }
      if (job.ended) return refuse(res, 401, 'this token is not a running job.');
      if (hangUp.signal.aborted) return;
      // From here to the request nothing is awaited, so no other request of the job comes between.
      const refused = reserve(job, most);
      if (refused) {
        job.refused = refused;
        return refuse(res, 400, `the request was not sent: ${refused.why}`);
      }
    }
    let upstream: Response;
    try {
      upstream = await fetch(this.upstream + url.pathname + url.search, {
        method: 'POST',
        headers,
        body: raw,
        redirect: 'error',
        signal: hangUp.signal,
      });
    } catch (e) {
      // Without a connection nothing was asked; otherwise the API may have worked on it.
      const never = NOT_CONNECTED.has(String((e as { cause?: { code?: unknown } }).cause?.code));
      if (!free) settle(job, most, { tokens: 0, costUsd: 0, whole: never });
      throw e;
    }
    const out: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!['content-encoding', 'content-length', 'transfer-encoding', 'connection'].includes(name)) out[name] = value;
    });
    res.writeHead(upstream.status, out);
    const count = counter(model, upstream.headers.get('content-type') ?? '');
    try {
      if (upstream.body)
        for await (const chunk of upstream.body as AsyncIterable<Uint8Array>) {
          count.add(chunk);
          res.write(chunk);
        }
    } finally {
      const counted = count.done();
      // An error of the API is not billed.
      if (!free) settle(job, most, { ...counted, whole: counted.whole || upstream.status >= 400 });
    }
    res.end();
  }

  /** The API's own count of a request's input, which is free; undefined when it gives none. */
  private async countInput(
    body: Body,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<number | undefined> {
    try {
      const reply = await fetch(`${this.upstream}/v1/messages/count_tokens`, {
        method: 'POST',
        headers: { ...headers, accept: 'application/json' },
        body: JSON.stringify(Object.fromEntries(COUNTED.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]))),
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(COUNT_WAIT_MS)]),
      });
      const { input_tokens: input } = (await reply.json()) as { input_tokens?: unknown };
      return reply.ok && typeof input === 'number' && input > 0 ? input : undefined;
    } catch {
      return undefined;
    }
  }
}

const COUNT_WAIT_MS = 30_000;
/** A connection that was never made. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH']);

const spent = (job: Job) => job.costUsd + job.unknownUsd;
const fits = (job: Job, most: number) => spent(job) + job.heldUsd + most <= job.budgetUsd + 1e-9;

/** Holds the most a request can cost, or says why it does not fit. */
function reserve(job: Job, most: number): CreditRefusal | undefined {
  if (!fits(job, most)) {
    const cap = `the job's API-credit cap of ${usd(job.budgetUsd)}`;
    const left = Math.max(0, job.budgetUsd - spent(job) - job.heldUsd);
    return {
      byJob: true,
      why:
        `it may cost up to ${usd(most)}, and ${usd(left)} is left of ${cap} ` +
        `(${usd(spent(job))} spent, ${usd(job.heldUsd)} held by its running requests).`,
    };
  }
  const day = job.day?.({
    spentUsd: spent(job),
    countedUsd: job.costUsd,
    heldUsd: job.heldUsd,
    needUsd: most,
  });
  if (day && 'refused' in day) return { byJob: false, why: day.refused };
  if (day) job.budgetUsd = day.budgetUsd;
  job.heldUsd += most;
  // A later request went out, so an earlier refusal does not explain how the job ends.
  delete job.refused;
  return undefined;
}

/** An answer ended: its cost is counted, and its reservation goes, all but what an answer without a whole count may cost. */
function settle(job: Job, most: number, counted: { tokens: number; costUsd: number; whole: boolean }): void {
  try {
    const day = job.day?.({ spentUsd: spent(job), countedUsd: job.costUsd, heldUsd: job.heldUsd, needUsd: 0 });
    if (day && 'budgetUsd' in day) job.budgetUsd = day.budgetUsd;
  } catch {
    // The day could not be read: the cost still counts, on the day of the job's reservation.
  }
  job.heldUsd = Math.max(0, job.heldUsd - most);
  job.tokens += counted.tokens;
  job.costUsd += counted.costUsd;
  if (counted.whole) return;
  job.cut = true;
  job.unknownUsd += Math.max(0, most - counted.costUsd);
}

/**
 * Reads the usage from a JSON reply or an event stream (message_start, then message_delta's running totals). `whole`
 * says the reply ended as the API ends one, with its usage: a stream with its message_stop, a JSON body that parses. A
 * stream cut before that has counted its input but not the output it streamed, which arrives in message_delta at the end.
 */
function counter(model: string, contentType: string) {
  const decoder = new TextDecoder();
  let text = '';
  const usage: Usage = {};
  let whole = false;
  let output = false;
  const merge = (u: unknown) => {
    if (u && typeof u === 'object') Object.assign(usage, u);
  };
  const sse = contentType.includes('text/event-stream');
  const lines = (final: boolean) => {
    const parts = text.split('\n');
    text = final ? '' : parts.pop()!;
    for (const line of parts) {
      if (!line.startsWith('data:')) continue;
      try {
        const event = JSON.parse(line.slice(5)) as { type?: string; message?: { usage?: unknown }; usage?: unknown };
        if (event.type === 'message_start') merge(event.message?.usage);
        if (event.type === 'message_delta') {
          merge(event.usage);
          output = isCount(usage.output_tokens);
        }
        if (event.type === 'message_stop') whole = true;
      } catch {
        // not an event line
      }
    }
  };
  return {
    add(chunk: Uint8Array) {
      text += decoder.decode(chunk, { stream: true });
      if (sse) lines(false);
    },
    done() {
      text += decoder.decode();
      if (sse) lines(true);
      else
        try {
          merge((JSON.parse(text) as { usage?: unknown }).usage);
          whole = true;
          output = isCount(usage.output_tokens);
        } catch {
          // a reply cut before its end does not parse
        }
      return { ...costOf(model, usage), whole: whole && output && isCount(usage.input_tokens) };
    },
  };
}
