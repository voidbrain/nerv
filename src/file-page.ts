/**
 * B-647-T06: an HTML file of this Mac shown as a page, in a frame of the file window. It may be anyone's: a program wrote
 * it. So what makes a browser act is taken out of it first (src/page-clean.ts): elements that load, run or send, and where
 * its links lead. A policy alone does not do that: a browser opens some connections, for a hint in the page or a press on
 * a link, without asking it. Then it is served with a policy of its own, on an address that opens once:
 * - `sandbox`: it runs no script, sends no form, opens no window and has an origin of its own. In the header, so it
 *   holds without the frame too. No policy keeps a script from the network: Chromium sends over WebRTC whatever it says;
 * - no request, picture, font, frame or form but what stands in the file itself;
 * - only NERV's own pages may frame it, and NERV's own policy keeps the frame from going to another site.
 * The text is what src/files.ts gives the page for the same file, its secrets hidden. test/file-page-network.browser.mjs
 * counts the connections of such a page.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export const FILE_PAGE_PATH = '/api/files/page';
export const FILE_PAGE_POLICY = [
  'sandbox',
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

/** The frame asks at once; an address that nobody asked for is no use later. */
const KEEP_MS = 30_000;
const MAX_KEPT = 16;

export class FilePages {
  private readonly kept = new Map<string, { html: string; until: number }>();
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** The ticket of the page's one address. */
  keep(html: string): string {
    for (const [ticket, { until }] of this.kept) if (until <= this.now()) this.kept.delete(ticket);
    while (this.kept.size >= MAX_KEPT) this.kept.delete(this.kept.keys().next().value!);
    const ticket = randomBytes(32).toString('hex');
    this.kept.set(ticket, { html, until: this.now() + KEEP_MS });
    return ticket;
  }

  /** Answers a frame that asks for a page: it carries no sign-in, only the ticket. False for any other request. */
  serve(req: IncomingMessage, res: ServerResponse, url: URL): boolean {
    if (req.method !== 'GET' || url.pathname !== FILE_PAGE_PATH) return false;
    const ticket = url.searchParams.get('ticket') ?? '';
    const page = this.kept.get(ticket);
    this.kept.delete(ticket);
    const html = page && page.until > this.now() ? page.html : undefined;
    res.writeHead(html === undefined ? 404 : 200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': FILE_PAGE_POLICY,
      'Referrer-Policy': 'no-referrer',
      'X-DNS-Prefetch-Control': 'off',
    });
    res.end(html ?? '');
    return true;
  }
}
