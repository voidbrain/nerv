import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { isLongPrompt } from './long-prompt.ts';

/**
 * F-213-T02 (review of #1587): the owner's Console API key stays in NERV's process. Each claude-sdk job gets a random
 * token that works only through this proxy on 127.0.0.1 and only while the job runs; the proxy swaps in the real key,
 * forwards the Messages endpoints only and counts each job's tokens and cost from the responses. The agent, its CLI and
 * their tools never see the real key.
 *
 * B-603: before a paid request is sent, the most it can cost is reserved in the job's budget, beside what the job spent
 * and what its running requests may still cost; one that does not fit is not sent and says why. Its answer settles the
 * reservation to the real cost. An answer without a whole count (cut short, no usage) keeps all of it.
 * Only what NERV knows and can price is sent (FIELDS, BETAS): the API bills input that is not in the request for some
 * of its features, such as message threads.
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
/** A US-only workspace bills 1.1 times every token rate; reserved up front, as only the answer names the region. */
const US_ONLY = 1.1;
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
  inference_geo?: string | null;
}

/** Zero or more, and read without losing a digit. */
const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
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
  const long = p.longInput !== undefined && isLongPrompt(input, read, written);
  const inRate = long ? p.longInput! : p.input;
  const outRate = long ? p.longOutput! : p.output;
  const geo = (u.inference_geo ?? 'global') === 'global' ? 1 : US_ONLY;
  const usd =
    input * inRate +
    output * outRate +
    read * (long ? p.cacheRead * (p.longInput! / p.input) : p.cacheRead) +
    (written - written1h) * inRate * CACHE_WRITE +
    written1h * inRate * CACHE_WRITE_1H;
  return { tokens: input + output + read + written, costUsd: (usd * geo) / 1e6 };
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

/**
 * The fields, blocks, their keys, beta headers and API version a request may have: what the bundled CLI sends (0.3.346,
 * seen with both models against a stand-in API) and a few documented ones, all priced by the request's own tokens. An
 * update of the CLI that sends another is refused, with its place and none of its text, which could be a secret or a
 * prompt: read in the API's docs what it bills before adding it.
 */
const FIELDS = new Set([
  ...['model', 'messages', 'system', 'tools', 'tool_choice', 'max_tokens', 'stream', 'thinking', 'output_config'],
  ...['context_management', 'metadata', 'cache_control', 'stop_sequences', 'temperature'],
]);
const KEYS = {
  message: 'role content output_config',
  output: 'effort format',
  cache: 'type ttl',
  thinking: 'type budget_tokens display',
  choice: 'type name disable_parallel_tool_use',
  metadata: 'user_id',
  tool:
    'type name description input_schema input_examples cache_control defer_loading eager_input_streaming strict ' +
    'max_characters',
  source: 'type media_type data url file_id content',
};
const EDITS: Record<string, string> = {
  clear_tool_uses_20250919: 'type trigger keep clear_at_least clear_tool_inputs exclude_tools',
  clear_thinking_20251015: 'type keep',
};
const BLOCKS: Record<string, string> = {
  text: 'type text cache_control citations',
  thinking: 'type thinking signature',
  redacted_thinking: 'type data',
  tool_use: 'type id name input caller cache_control',
  tool_result: 'type tool_use_id content is_error cache_control',
  image: 'type source cache_control',
  document: 'type source title context citations cache_control',
  tool_reference: 'type tool_name name cache_control',
  tool_addition: 'type tool cache_control',
  tool_removal: 'type tool cache_control',
};
const BETAS = new Set([
  'claude-code-20250219',
  'interleaved-thinking-2025-05-14',
  'context-management-2025-06-27',
  'per-turn-control-2026-07-01',
  'mid-conversation-tool-changes-2026-07-01',
  'thinking-token-count-2026-05-13',
  'effort-2025-11-24',
  'thinking-display-updates-2026-08-18',
  // Only asks for a token after a refusal; the field that would use it is not sent.
  'fallback-credit-2026-06-01',
]);
const API_VERSION = '2023-06-01';

/** The values of the keys that hold a number or decide a price. JSON reads 1e999 as Infinity and sends it as null. */
const VALUES: Record<string, (v: unknown) => boolean> = {
  max_tokens: (v) => isWhole(v) && v <= MAX_OUTPUT,
  budget_tokens: (v) => isWhole(v) && v <= MAX_OUTPUT,
  max_characters: isWhole,
  value: isWhole,
  temperature: (v) => typeof v === 'number' && v >= 0 && v <= 1,
  ttl: (v) => v === '5m' || v === '1h',
};
const otherValue = (where: string, v: Record<string, unknown>, keys: readonly string[]) => {
  const key = keys.find((k) => v[k] !== undefined && !VALUES[k]!(v[k]));
  return key && `${where}${key} with this value`;
};

/**
 * What is wrong with an object of a request: another shape, a `type` that is no text, a key that is not among the known
 * ones, or a number the API does not take. Undefined when nothing is, also when it is not there.
 */
function otherKey(where: string, v: unknown, known: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) return `${where} in this shape`;
  const { type, cache_control: cache } = v as Record<string, unknown>;
  if (type !== undefined && type !== null && typeof type !== 'string') return `${where}.type in this shape`;
  const keys = known.split(' ');
  if (Object.keys(v).some((k) => !keys.includes(k))) return `an unknown key in ${where}`;
  return (
    otherValue(
      `${where}.`,
      v as Record<string, unknown>,
      keys.filter((k) => Object.hasOwn(VALUES, k)),
    ) ?? otherKey(`${where}.cache_control`, cache, KEYS.cache)
  );
}

/** The first thing `check` finds in a list; anything else than a list of objects is one. */
function inList(where: string, v: unknown, check: (item: Record<string, unknown>) => string | undefined) {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) return `${where} in this shape`;
  for (const item of v as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return `${where} in this shape`;
    const found = check(item as Record<string, unknown>);
    if (found) return found;
  }
  return undefined;
}

/** What is not known in a text or a list of blocks, also inside a tool's result or a document. */
function otherBlock(where: string, content: unknown): string | undefined {
  if (typeof content === 'string') return undefined;
  return inList(where, content, (block) => {
    const { type } = block;
    if (typeof type !== 'string' || !Object.hasOwn(BLOCKS, type)) return `an unknown block in ${where}`;
    const tool = block.tool as { type?: unknown } | null | undefined;
    const caller = block.caller as { type?: unknown } | null | undefined;
    // A tool named without its type would get no token count.
    if (tool && tool.type !== 'tool_reference') return `an unknown type in ${type}.tool`;
    if (caller?.type !== undefined && caller.type !== 'direct') return `an unknown caller in ${type}`;
    return (
      otherKey(type, block, BLOCKS[type]!) ??
      otherKey(`${type}.tool`, tool, BLOCKS.tool_reference!) ??
      otherKey(`${type}.caller`, caller, 'type') ??
      otherKey(`${type}.source`, block.source, KEYS.source) ??
      otherBlock(`${type}.content`, block.content) ??
      otherBlock(`${type}.source.content`, (block.source as { content?: unknown } | null | undefined)?.content)
    );
  });
}

/**
 * What in a request NERV does not know, or has no price for: its cost then has no upper limit here. A tool's input and
 * schema, and citations are the API's or the job's own words, and are not looked into.
 */
function unpriced(body: Body, headers: Record<string, string>, query: string): string | undefined {
  if (Object.keys(body).some((k) => !FIELDS.has(k))) return 'an unknown key at the top of the request';
  const beta = headers['anthropic-beta']
    ?.split(',')
    .map((b) => b.trim())
    .some((b) => b && !BETAS.has(b));
  if (beta) return 'an unknown beta header';
  const version = headers['anthropic-version'];
  if (version !== undefined && version !== API_VERSION) return 'an unknown API version';
  if (query && query !== '?beta=true') return 'an unknown address option';
  return (
    otherValue('', body, ['max_tokens', 'temperature']) ??
    otherKey('cache_control', body.cache_control, KEYS.cache) ??
    otherKey('thinking', body.thinking, KEYS.thinking) ??
    otherKey('tool_choice', body.tool_choice, KEYS.choice) ??
    otherKey('metadata', body.metadata, KEYS.metadata) ??
    otherKey('output_config', body.output_config, KEYS.output) ??
    inList('tools', body.tools, (tool) =>
      tool.type !== undefined && !(typeof tool.type === 'string' && OWN_TOOL.test(tool.type))
        ? 'an unknown tool in tools'
        : otherKey('tools', tool, KEYS.tool),
    ) ??
    otherKey('context_management', body.context_management, 'edits') ??
    inList(
      'context_management.edits',
      (body.context_management as { edits?: unknown } | null | undefined)?.edits,
      ({ type, ...rest }) => {
        if (typeof type !== 'string' || !Object.hasOwn(EDITS, type))
          return 'an unknown edit in context_management.edits';
        const limits = ['trigger', 'keep', 'clear_at_least'].filter((k) => rest[k] && typeof rest[k] === 'object');
        return (
          otherKey(type, rest, EDITS[type]!) ??
          limits.map((k) => otherKey(`${type}.${k}`, rest[k], 'type value')).find(Boolean)
        );
      },
    ) ??
    otherBlock('system', body.system) ??
    inList(
      'messages',
      body.messages,
      (message) =>
        otherKey('messages', message, KEYS.message) ??
        otherKey('messages.output_config', message.output_config, KEYS.output) ??
        otherBlock('messages.content', message.content),
    )
  );
}

/**
 * The request as NERV read it, which is what it sends: another reader could take the other one of a key given twice.
 * `extra` is what keeps it from being sent.
 */
function asSent(body: Body, headers: Record<string, string>, query: string): { text: string; extra?: string } {
  try {
    let infinite = false;
    const text = JSON.stringify(body, (_, v: unknown) => {
      if (typeof v === 'number' && !Number.isFinite(v)) infinite = true;
      return v;
    });
    const extra = unpriced(body, headers, query) ?? (infinite ? 'a number too large to read' : undefined);
    return extra === undefined ? { text } : { text, extra };
  } catch (e) {
    // The stack ran out.
    if (e instanceof RangeError) return { text: '', extra: 'a request with parts nested this deep' };
    throw e;
  }
}

/** The most a request can cost with `input` tokens: all of them written to the cache, and its largest answer. */
function mostCost(body: Body, text: string, input: number): number {
  // A whole number up to MAX_OUTPUT when it is there (VALUES).
  const output = (body.max_tokens as number | undefined) ?? MAX_OUTPUT;
  return costOf(body.model, {
    cache_creation_input_tokens: input,
    ...(/"ttl":"1h"/.test(text) ? { cache_creation: { ephemeral_1h_input_tokens: input } } : {}),
    output_tokens: output,
    inference_geo: 'us',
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
    let body: Body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Body;
    } catch {
      return refuse(res, 400, 'the request is not JSON.');
    }
    const model: unknown = body?.model;
    if (typeof model !== 'string' || !Object.hasOwn(PRICES, model))
      return refuse(res, 400, `a job runs on ${Object.keys(PRICES).join(' or ')} only.`);
    const free = url.pathname !== '/v1/messages';
    const known: Record<string, string> = {};
    for (const name of FORWARD) {
      const value = req.headers[name];
      if (typeof value === 'string') known[name] = value;
    }
    const { text, extra } = asSent(body, known, url.search);
    if (extra !== undefined) {
      const why =
        `${extra} cannot be priced. NERV sends only what it knows; ` +
        'a new version of the Claude CLI may need an update of NERV.';
      job.refused = { byJob: false, why };
      return refuse(res, 400, `the request was not sent: ${why}`);
    }
    const key = this.key();
    if (!key) return refuse(res, 401, 'no API-credit key: run nerv job key.');
    const headers = { ...known, 'x-api-key': key };
    // The upstream call stops when the job hangs up, so a cancelled job stops generating; a redirect is never followed
    // (fetch would resend x-api-key to the new host).
    const hangUp = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) hangUp.abort();
    });
    let most = 0;
    if (!free) {
      // A token has at least one byte, but a picture, a file or a tool given by name can have more tokens than bytes.
      const sized = !/"type":"(image|document|tool_reference)"/.test(text);
      most = sized ? mostCost(body, text, Buffer.byteLength(text) + PROMPT_SLACK) : Infinity;
      if (!fits(job, most)) {
        const answer = mostCost(body, text, 0);
        // Counting helps only when the largest answer fits by itself.
        if (fits(job, answer)) {
          const input = await this.countInput(body, headers, hangUp.signal);
          if (input !== undefined) most = mostCost(body, text, Math.ceil(input * COUNT_MARGIN) + PROMPT_SLACK);
          else if (!sized)
            return refuse(
              res,
              400,
              'the request was not sent: its pictures, files or tools given by name cannot be priced.',
            );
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
        body: text,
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
  let day: ReturnType<CreditDay> | undefined;
  try {
    day = job.day?.({ spentUsd: spent(job), countedUsd: job.costUsd, heldUsd: job.heldUsd, needUsd: most });
  } catch {
    return { byJob: false, why: "NERV could not save the day's API-credit spend (is the disk full?)." };
  }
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
    // The new day could not be saved: the job's next request tries again, and is not sent before it is.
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
          // Its own count: message_start already carries a first output token.
          output = isCount((event.usage as Usage | undefined)?.output_tokens);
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
