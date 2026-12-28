import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { startEgressProxy, type EgressProxyOptions } from './egress-proxy.ts';
import { detectPhotoMime, MAX_PHOTO_BYTES, type PhotoMimeType } from './photos.ts';

/**
 * F-143-T02: the Openverse image source (docs/decisions/item-image-attach.md, "The Openverse source").
 * Every request goes through a one-destination egress proxy; results are tainted outside data; the full image is
 * fetched only by an explicit `download` after the owner accepted a candidate.
 */

/** Every Creative Commons licence and the public-domain marks (owner 2026-12-09: "no derivatives" allowed). */
const ALLOWED_LICENSES = ['by', 'by-sa', 'by-nd', 'by-nc', 'by-nc-sa', 'by-nc-nd', 'cc0', 'pdm'] as const;
/** The design page's page size; F-143-T02 asks for at most 8. */
const PAGE_SIZE = 6;
const RECENT_MS = 30 * 60_000;
const DEFAULT_RETRY_AFTER_S = 60;
const MAX_SEARCH_BYTES = 1024 * 1024;
const MAX_THUMBNAIL_BYTES = 1024 * 1024;
const MAX_LABEL_CHARS = 300;
/** Recent candidates kept in memory (20 searches): the oldest is forgotten first. */
const MAX_RECENT = 120;

export interface OpenverseCandidate {
  readonly id: string;
  readonly title: string;
  /** A same-origin path: the surface never carries a third-party URL. */
  readonly thumbnail: string;
  readonly sourceUrl: string;
  readonly license: string;
  readonly licenseUrl: string;
  readonly creator: string;
  readonly attribution: string;
  readonly tainted: true;
}

export interface OpenverseImage {
  readonly bytes: Buffer;
  readonly mime: PhotoMimeType;
}

export interface OpenverseClientOptions {
  readonly baseUrl?: string;
  /** Optional Openverse client token, read from private configuration only. */
  readonly token?: string;
  readonly timeoutMs?: number;
  readonly now?: () => number;
  /** Extra trusted certificate (tests). */
  readonly ca?: string;
  /**
   * Test-only egress hook for full-image downloads: a `lookup` that maps an invented host to a local fake, and
   * `loopback: 'any'` to reach it. Unset in production, where a download never reaches loopback.
   */
  readonly imageEgress?: Pick<EgressProxyOptions, 'lookup' | 'loopback'>;
}

export class OpenverseBusyError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super(`Openverse is busy, try again later (in ${retryAfterSeconds} s).`);
    this.name = 'OpenverseBusyError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface Recent {
  readonly candidate: OpenverseCandidate;
  readonly imageUrl: string;
  readonly until: number;
  thumbnail?: OpenverseImage;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** Outside text shown to the owner: control and bidi-override characters become spaces, at most 300 characters. */
function label(v: unknown): string {
  const clean = text(v)
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return Array.from(clean).slice(0, MAX_LABEL_CHARS).join('');
}

/** A link shown to the owner: http(s) only, anything else is dropped. */
function webUrl(v: unknown): string {
  const raw = text(v);
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

/**
 * An image URL from Openverse is outside data: only http(s) on a DNS name, never an IP literal or localhost, so a
 * result cannot point NERV at a local or private service (the egress proxy also refuses names resolving there).
 */
function publicImageUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return '';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
  const host = url.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (!host || isIP(host) !== 0 || host === 'localhost' || host.endsWith('.localhost')) return '';
  return url.href;
}

export class OpenverseClient {
  private readonly baseUrl: string;
  private readonly token: string | undefined;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private readonly ca: string | undefined;
  private readonly imageEgress: Pick<EgressProxyOptions, 'lookup' | 'loopback'>;
  private readonly recent = new Map<string, Recent>();
  private busyUntil = 0;

  constructor(options: OpenverseClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://api.openverse.org').replace(/\/+$/, '');
    this.token = options.token;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.now = options.now ?? Date.now;
    this.ca = options.ca;
    this.imageEgress = { loopback: 'never', ...options.imageEgress };
  }

  /** Up to 6 licensed, attributed candidates; results without a licence or attribution are dropped. */
  async search(query: string): Promise<OpenverseCandidate[]> {
    const q = query.trim();
    if (!q) throw new Error('Openverse search query is empty.');
    if (q.length > 200) throw new Error('Openverse search query is longer than 200 characters.');
    const url = new URL(`${this.baseUrl}/v1/images/`);
    url.searchParams.set('q', q);
    url.searchParams.set('license', ALLOWED_LICENSES.join(','));
    url.searchParams.set('page_size', String(PAGE_SIZE));
    const res = await this.apiGet(url, MAX_SEARCH_BYTES);
    if (res.status !== 200) throw new Error(`Openverse search failed with HTTP ${res.status}.`);
    let body: unknown;
    try {
      body = JSON.parse(res.body.toString('utf8'));
    } catch {
      throw new Error('Openverse search returned malformed JSON.');
    }
    const results = (body as { results?: unknown }).results;
    if (!Array.isArray(results)) throw new Error('Openverse search returned no results list.');
    this.forgetExpired();
    const until = this.now() + RECENT_MS;
    const found: OpenverseCandidate[] = [];
    for (const raw of results as Record<string, unknown>[]) {
      if (found.length === PAGE_SIZE) break;
      const id = text(raw?.id);
      const license = text(raw?.license).toLowerCase();
      const licenseUrl = webUrl(raw?.license_url);
      const attribution = label(raw?.attribution);
      const imageUrl = publicImageUrl(text(raw?.url));
      if (!/^[\w-]{1,64}$/.test(id) || !licenseUrl || !attribution || !imageUrl) continue;
      if (!(ALLOWED_LICENSES as readonly string[]).includes(license)) continue;
      const candidate: OpenverseCandidate = {
        id,
        title: label(raw.title),
        thumbnail: `/api/openverse/thumbnails/${id}`,
        sourceUrl: webUrl(raw.foreign_landing_url),
        license,
        licenseUrl,
        creator: label(raw.creator),
        attribution,
        tainted: true,
      };
      this.recent.delete(id);
      this.recent.set(id, { candidate, imageUrl, until });
      if (this.recent.size > MAX_RECENT) this.recent.delete(this.recent.keys().next().value!);
      found.push(candidate);
    }
    return found;
  }

  /** F-143-T05: what chat needs from a search: the candidates, or how long to wait, or why there are none. */
  async searchForChat(
    query: string,
  ): Promise<{ candidates: OpenverseCandidate[] } | { busy: number } | { error: string }> {
    try {
      return { candidates: await this.search(query) };
    } catch (e) {
      if (e instanceof OpenverseBusyError) return { busy: e.retryAfterSeconds };
      return { error: (e instanceof Error ? e.message : 'no answer').slice(0, 300) };
    }
  }

  /** The candidate's preview, fetched once through the egress proxy and kept in memory for 30 minutes. */
  async thumbnail(id: string): Promise<OpenverseImage> {
    const entry = this.recentEntry(id);
    if (!entry.thumbnail) {
      const res = await this.apiGet(new URL(`${this.baseUrl}/v1/images/${id}/thumb/`), MAX_THUMBNAIL_BYTES);
      if (res.status !== 200) throw new Error(`Openverse thumbnail failed with HTTP ${res.status}.`);
      entry.thumbnail = image(res.body);
    }
    return entry.thumbnail;
  }

  /** The full image of an accepted candidate: called only after the owner's approval; 5 MiB, JPEG, PNG or WebP. */
  async download(id: string): Promise<OpenverseImage & { readonly candidate: OpenverseCandidate }> {
    const entry = this.recentEntry(id);
    const res = await egressGet(
      new URL(entry.imageUrl),
      {},
      MAX_PHOTO_BYTES,
      this.timeoutMs,
      this.ca,
      this.imageEgress,
    );
    if (res.status !== 200) throw new Error(`Image download failed with HTTP ${res.status}.`);
    return { ...image(res.body), candidate: entry.candidate };
  }

  private recentEntry(id: string): Recent {
    this.forgetExpired();
    const entry = this.recent.get(id);
    if (!entry) throw new Error(`Image ${id} is not from a recent search.`);
    return entry;
  }

  private forgetExpired(): void {
    const now = this.now();
    for (const [id, entry] of this.recent) if (entry.until <= now) this.recent.delete(id);
  }

  private async apiGet(url: URL, maxBytes: number): Promise<EgressResponse> {
    const now = this.now();
    if (now < this.busyUntil) throw new OpenverseBusyError(Math.ceil((this.busyUntil - now) / 1000));
    const headers: Record<string, string> = { accept: 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await egressGet(url, headers, maxBytes, this.timeoutMs, this.ca);
    if (res.status === 429) {
      const seconds = retryAfterSeconds(res.retryAfter, now);
      this.busyUntil = now + seconds * 1000;
      throw new OpenverseBusyError(seconds);
    }
    return res;
  }
}

function image(bytes: Buffer): OpenverseImage {
  const mime = detectPhotoMime(bytes);
  if (!mime) throw new Error('The image is not a JPEG, PNG or WebP.');
  return { bytes, mime };
}

function retryAfterSeconds(header: string | undefined, now: number): number {
  if (header && /^\d+$/.test(header.trim())) return Math.max(1, Number(header.trim()));
  const at = header ? Date.parse(header) : NaN;
  return Number.isFinite(at) && at > now ? Math.ceil((at - now) / 1000) : DEFAULT_RETRY_AFTER_S;
}

interface EgressResponse {
  readonly status: number;
  readonly retryAfter: string | undefined;
  readonly body: Buffer;
}

/** One GET through an egress proxy that allows only the target's host and port; no redirects are followed. */
async function egressGet(
  target: URL,
  headers: Record<string, string>,
  maxBytes: number,
  timeoutMs: number,
  ca: string | undefined,
  proxyOptions: Pick<EgressProxyOptions, 'lookup' | 'loopback'> = {},
): Promise<EgressResponse> {
  if (target.protocol !== 'http:' && target.protocol !== 'https:')
    throw new Error(`Unsupported protocol ${target.protocol}`);
  const port = Number(target.port) || (target.protocol === 'https:' ? 443 : 80);
  const proxy = await startEgressProxy({ ...proxyOptions, allowedDestinations: [`${target.hostname}:${port}`] });
  // B-378-T04: the proxy answers only the holder of its token, given as the credentials of its URL.
  const proxyUrl = new URL(proxy.url);
  const proxyAuthorization =
    'Basic ' +
    Buffer.from(`${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`).toString('base64');
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      if (target.protocol === 'http:') {
        const req = httpRequest(
          {
            host: '127.0.0.1',
            port: proxy.port,
            path: target.href,
            headers: { ...headers, host: target.host, 'proxy-authorization': proxyAuthorization },
            signal,
          },
          resolve,
        );
        req.on('error', reject);
        req.end();
        return;
      }
      const tunnel = httpRequest({
        host: '127.0.0.1',
        port: proxy.port,
        method: 'CONNECT',
        path: `${target.hostname}:${port}`,
        headers: { 'proxy-authorization': proxyAuthorization },
        signal,
      });
      tunnel.on('error', reject);
      tunnel.on('connect', (answer, socket) => {
        if (answer.statusCode !== 200) {
          socket.destroy();
          reject(new Error(`The egress proxy refused ${target.host} (HTTP ${answer.statusCode}).`));
          return;
        }
        const host = target.hostname.replace(/^\[|\]$/g, '');
        const req = httpsRequest(
          {
            host,
            port,
            path: `${target.pathname}${target.search}`,
            headers,
            signal,
            // No agent: an agent (even `agent: false`) would open its own socket and bypass the tunnel.
            createConnection: () =>
              tlsConnect({ socket, host, ...(isIP(host) ? {} : { servername: host }), ...(ca ? { ca } : {}) }),
          },
          resolve,
        );
        req.on('error', reject);
        req.end();
      });
      tunnel.end();
    });
    const declared = Number(res.headers['content-length']);
    const tooLarge = () => new Error(`The response is larger than ${formatLimit(maxBytes)}.`);
    if (declared > maxBytes) {
      res.destroy();
      throw tooLarge();
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res) {
      size += (chunk as Buffer).length;
      if (size > maxBytes) {
        res.destroy();
        throw tooLarge();
      }
      chunks.push(chunk as Buffer);
    }
    const retryAfter = res.headers['retry-after'];
    return { status: res.statusCode ?? 0, retryAfter, body: Buffer.concat(chunks) };
  } catch (err) {
    if (signal.aborted) throw new Error(`The request to ${target.host} timed out after ${timeoutMs} ms.`);
    throw err;
  } finally {
    await proxy.close();
  }
}

function formatLimit(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${bytes / (1024 * 1024)} MiB` : `${bytes} bytes`;
}
