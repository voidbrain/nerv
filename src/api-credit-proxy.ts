import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';

/**
 * F-213-T02 (review of #1587): the owner's Console API key stays in NERV's process. Each claude-sdk job gets a random
 * token that works only through this proxy on 127.0.0.1 and only while the job runs; the proxy swaps in the real key,
 * forwards the Messages endpoints only, counts each job's tokens and cost from the responses and refuses a job's
 * requests once its cost reaches its budget. The agent, its CLI and their tools never see the real key.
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

export interface CreditGrant {
  baseUrl: string;
  token: string;
  /** B-387 review: `cut` when a reply ended before its last event (a hang-up, a dropped stream): its count is short. */
  usage(): { tokens: number; costUsd: number; cut?: boolean };
  /** B-387: resolves once no request of the job is in flight, so its usage includes every request it made. */
  idle(): Promise<void>;
  revoke(): void;
}

interface Job {
  budgetUsd: number;
  tokens: number;
  costUsd: number;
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

  /** A token for one job, refused once its counted cost reaches `budgetUsd` or once revoked. */
  async grant(budgetUsd: number): Promise<CreditGrant> {
    const port = await this.listen();
    const token = `nerv-job-${randomBytes(32).toString('base64url')}`;
    const job: Job = { budgetUsd, tokens: 0, costUsd: 0, inflight: 0, idle: [], cut: false };
    this.jobs.set(token, job);
    return {
      baseUrl: `http://127.0.0.1:${port}`,
      token,
      usage: () => ({
        tokens: job.tokens,
        costUsd: Math.round(job.costUsd * 1e6) / 1e6,
        ...(job.cut ? { cut: true } : {}),
      }),
      idle: () => (job.inflight ? new Promise<void>((done) => job.idle.push(done)) : Promise.resolve()),
      revoke: () => void this.jobs.delete(token),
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
    const body = Buffer.concat(chunks);
    let model: unknown;
    try {
      model = (JSON.parse(body.toString('utf8')) as { model?: unknown }).model;
    } catch {
      return refuse(res, 400, 'the request is not JSON.');
    }
    if (typeof model !== 'string' || !PRICES[model])
      return refuse(res, 400, `a job runs on ${Object.keys(PRICES).join(' or ')} only.`);
    if (job.costUsd >= job.budgetUsd)
      return refuse(res, 400, `the job reached its API-credit cap of $${job.budgetUsd.toFixed(2)}.`);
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
    const upstream = await fetch(this.upstream + url.pathname + url.search, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: hangUp.signal,
    });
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
      const { tokens, costUsd, whole } = count.done();
      if (!whole) job.cut = true;
      job.tokens += tokens;
      job.costUsd += costUsd;
    }
    res.end();
  }
}

/**
 * Reads the usage from a JSON reply or an event stream (message_start, then message_delta's running totals). `whole`
 * says the reply ended as the API ends one: a stream with its message_stop, a JSON body that parses. A stream cut
 * before that has counted its input but not the output it streamed, which arrives in message_delta at the end.
 */
function counter(model: string, contentType: string) {
  const decoder = new TextDecoder();
  let text = '';
  const usage: Usage = {};
  let whole = false;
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
        if (event.type === 'message_delta') merge(event.usage);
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
        } catch {
          // a reply cut before its end does not parse
        }
      return { ...costOf(model, usage), whole };
    },
  };
}
