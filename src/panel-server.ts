/**
 * F-011-T08: the panel link, for a small screen on the home Wi-Fi (docs/decisions/native-approvals.md, "Panels"). The
 * only listener of NERV that opens on the network, and only while config has `panel`. It is its own server and not more
 * routes of `makeServer`: it knows a panel's key and nothing else (no admin token, session, companion, page or socket),
 * and answers the five operations below. Its answers are short plain text without secrets or folders of this machine.
 */
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import type { AddressInfo, Socket } from 'node:net';
import { allApprovals } from './approval-pages.ts';
import { redactOutput } from './coding-job-output.ts';
import { toApproval } from './dashboard-view.ts';
import type { DateLanguage } from './dates.ts';
import { builtinTools } from './executors.ts';
import { askWords } from './home-view.ts';
import type { Approval, Card } from './ledger.ts';
import { cardVersion } from './ledger-approvals.ts';
import { panelHost, type NativeAuth, type PanelClient } from './native-auth.ts';
import { privateIpv4 } from './printer-lan.ts';
import type { StoreApi } from './runtime-api.ts';
import { body } from './server.ts';
import { workUsageStore, type UsageView } from './usage-allowance.ts';
import { panelCredit, panelUsage, readUsage } from './usage-read.ts';

const TITLE = 60;
const TEXT = 240;
const QUESTION = 200;
const ANSWER = 300;
const MINUTE = 60_000;
/** Per panel and minute; wrong keys count per address. */
const LIMITS = { read: 60, decide: 10, ask: 6, 'wrong key': 10 };

export interface PanelOptions {
  auth: NativeAuth;
  tls: { key: Buffer; cert: Buffer };
  settings: () => { language: DateLanguage; timeZone: string };
  /** NERV's data home: its path never leaves in an answer. */
  home: string;
  onAttack?: (detail: string) => void;
  /** The work-usage store with the agents' allowances. */
  usageStore?: string;
  /** The panel waits 20 seconds at most for an answer. */
  waitMs?: number;
}

/** An answer other than 200. */
class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Only this machine and the private IPv4 ranges: a router that forwards the port opens nothing. */
export const panelAddress = (address = ''): boolean => address.startsWith('127.') || privateIpv4(address);

/** One line of plain text within `max`; `whole` is false when the owner would not see all of it as it is. */
function line(text: string, max: number, home: string): { text: string; whole: boolean } {
  const shown = redactOutput(text);
  const flat = shown
    .replaceAll(home, '[NERV data]')
    .replaceAll(homedir(), '~')
    .replace(/[\p{C}\s]+/gu, ' ')
    .trim();
  const letters = Array.from(flat);
  const fits = flat.length <= max;
  let cut = flat;
  if (!fits) {
    cut = '';
    for (const c of letters)
      if (cut.length + c.length < max) cut += c;
      else break;
    cut += '…';
  }
  // What the owner cannot judge: a hidden secret, NERV's own data, a character that shows nothing or turns the text around.
  const odd = /[^\P{C}\t\n\r]/u.test(text);
  return { text: cut, whole: fits && shown === text && !odd && !text.includes(home) };
}

/** The strongest class, what removes or cannot be undone, what outside text asked for, and any tool not NERV's own. */
const dashboardOnly = (card: Card): boolean => {
  const tool = builtinTools.find((t) => t.name === card.tool);
  return (
    !tool ||
    tool.removes === true ||
    card.tool === 'kaji.run' ||
    card.pattern === 'blue' ||
    !['read', 'write-local', 'write-external'].includes(card.effect) ||
    card.outside !== undefined
  );
};

function panelCard(a: Approval, panel: PanelClient, options: PanelOptions, now: number) {
  const { language, timeZone } = options.settings();
  const words = askWords(toApproval(a), language, timeZone);
  const title = line(words.title, TITLE, options.home);
  const text = line(
    [...words.fields.map((f) => (f.name ? `${f.name}: ${f.value}` : f.value)), words.undo, words.why]
      .filter(Boolean)
      .join(' · '),
    TEXT,
    options.home,
  );
  const ends = Date.parse(a.expires);
  return {
    id: a.id,
    version: cardVersion(a),
    title: title.text,
    text: text.text,
    canDecide: panel.scopes.includes('decide') && title.whole && text.whole && !dashboardOnly(a.card),
    expiresInS: Number.isFinite(ends) ? Math.max(0, Math.floor((ends - now) / 1000)) : null,
  };
}

/** Resolves to undefined when `work` takes longer than `ms`; `work` goes on. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<undefined>((done) => {
        timer = setTimeout(() => done(undefined), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function makePanelServer(store: StoreApi, options: PanelOptions): Server {
  const waitMs = options.waitMs ?? 18_000;
  const counts = new Map<string, { since: number; n: number }>();
  const asking = new Set<string>();
  let last: { at: number; approvals: number; queues: Record<'running' | 'waiting' | 'stopped', number> } | undefined;

  let usage: { at: number; view: UsageView | null } | undefined;

  /** Counts one more; true once `who` is over the limit of this minute. */
  const over = (who: string, kind: keyof typeof LIMITS): boolean => {
    const now = Date.now();
    for (const [key, c] of counts) if (now - c.since >= MINUTE) counts.delete(key);
    const key = `${kind} ${who}`;
    const count = counts.get(key) ?? { since: now, n: 0 };
    counts.set(key, { ...count, n: count.n + 1 });
    return count.n >= LIMITS[kind];
  };
  const blocked = (address: string): boolean => {
    const count = counts.get(`wrong key ${address}`);
    return !!count && count.n >= LIMITS['wrong key'] && Date.now() - count.since < MINUTE;
  };
  const wrongKey = (address: string, message: string): Refusal => {
    if (!over(address, 'wrong key')) return new Refusal(401, message);
    options.onAttack?.(`from ${address}`);
    return new Refusal(429, 'Too many attempts. Wait a minute.');
  };

  const status = async () => {
    try {
      const approvals = (await allApprovals(store)).length;
      const queues = { running: 0, waiting: 0, stopped: 0 };
      for (const { state } of store.queueHealth?.() ?? [])
        queues[state === 'working' ? 'running' : state === 'paused' || state === 'stopped' ? 'stopped' : 'waiting']++;
      last = { at: Date.now(), approvals, queues };
    } catch (e) {
      // NERV is busy: the last reading, whose age says so.
      if (!last) throw e;
    }
    // NERV keeps no reading of the printer: it reads it only when asked, through the gate.
    // F-011-T11: without a reading the panel says so; the rest of the status still counts.
    // The store holds over a thousand files and a panel asks every 10 seconds: read once a minute, as the header does.
    if (!usage || Date.now() - usage.at >= MINUTE)
      usage = {
        at: Date.now(),
        view: await readUsage(store, options.usageStore ?? workUsageStore()).catch(() => null),
      };
    const agents = usage.view ? panelUsage(usage.view, Date.now()) : [];
    const credit = usage.view ? panelCredit(usage.view, Date.now()) : null;
    return {
      v: 1,
      approvals: last.approvals,
      queues: last.queues,
      printer: null,
      usage: agents,
      credit,
      ageMs: Date.now() - last.at,
    };
  };

  const recorded = async ({ id, card }: Approval, decision: 'approve' | 'reject', source: string) => {
    for (let after = 0; ;) {
      const page = await store.events(card.sortieId, after);
      for (const e of page)
        if (e.kind === `approval.${decision}`) {
          const said = e.payload as { approvalId: string; source: string };
          if (said.approvalId === id && said.source === source) return true;
        }
      if (!page.length) return false;
      after = page.at(-1)!.sequence;
    }
  };

  const decide = async (id: string, panel: PanelClient, b: Record<string, unknown>) => {
    const { version, decision } = b;
    if (
      Object.keys(b).sort().join() !== 'decision,version' ||
      typeof version !== 'string' ||
      (decision !== 'approve' && decision !== 'reject')
    )
      throw new Refusal(400, 'Give version and decision: approve or reject.');
    const shown = async () => (await allApprovals(store)).find((a) => a.id === id && cardVersion(a) === version);
    const changed = new Refusal(409, 'This card changed, expired or was decided.');
    const card = await shown();
    if (!card || !(Date.parse(card.expires) > Date.now())) throw changed;
    if (!panelCard(card, panel, options, Date.now()).canDecide)
      throw new Refusal(403, 'Decide this card in the dashboard.');
    const source = `panel:${panel.id}` as const;
    // The store compares the version again, in the same step as the decision.
    const deciding = (async () => store.decide(id, decision, source, { version }))();
    // The action may take minutes, and an answer can be lost: then the ledger says whether this decision was recorded.
    const done = await within(deciding, waitMs).catch(() => undefined);
    if (done ? done.decision === decision : await recorded(card, decision, source)) return { ok: true };
    throw done || !(await shown()) ? changed : new Refusal(503, 'NERV is busy. Look at the card again.');
  };

  const ask = async (panel: PanelClient, b: Record<string, unknown>, res: ServerResponse) => {
    const { question } = b;
    if (
      Object.keys(b).join() !== 'question' ||
      typeof question !== 'string' ||
      !question.trim() ||
      question.length > QUESTION ||
      question.trim().startsWith('/')
    )
      throw new Refusal(400, `Give a question of up to ${QUESTION} characters, not a command.`);
    if (!store.chat) throw new Refusal(503, 'Misato cannot answer now.');
    if (asking.has(panel.id)) throw new Refusal(429, 'One question at a time.');
    asking.add(panel.id);
    const stop = new AbortController();
    const gone = () => stop.abort();
    res.once('close', gone);
    try {
      const chat = store.chat(question.trim(), `panel:${panel.id.replaceAll('-', '').slice(0, 30)}`, {
        // Heard by a microphone, perhaps not the owner's: such words never pause a print by themselves (F-087-T16).
        quoted: true,
        signal: stop.signal,
      });
      chat.catch(() => undefined);
      const said = await within(chat, waitMs);
      const it = options.settings().language === 'it';
      const answer =
        said?.question?.text ??
        said?.reply ??
        (said?.waiting.length ? (it ? 'Serve la tua approvazione.' : 'This needs your approval.') : undefined);
      if (!answer) throw new Error('No answer.');
      return { answer: line(answer, ANSWER, options.home).text };
    } catch {
      throw new Refusal(503, 'Misato cannot answer now.');
    } finally {
      res.off('close', gone);
      stop.abort();
      asking.delete(panel.id);
    }
  };

  const answer = async (req: IncomingMessage, res: ServerResponse): Promise<[number, object]> => {
    const address = req.socket.remoteAddress ?? '';
    if (req.headers.origin) throw new Refusal(403, 'Panels only.');
    const route = `${req.method} ${req.url}`;
    const read = async () => {
      if (Number(req.headers['content-length'] ?? 0) > 1024) throw new Refusal(413, 'Request too large.');
      try {
        return await body(req, 1024);
      } catch {
        throw new Refusal(400, 'Invalid request.');
      }
    };
    if (route === 'POST /api/pairing/claim') {
      if (blocked(address)) throw wrongKey(address, '');
      const b = await read();
      try {
        if (Object.keys(b).some((k) => !['ticket', 'name', 'page'].includes(k))) throw new Error('Invalid invitation.');
        return [201, options.auth.claimPanel(b.ticket, Date.now(), panelHost(b.name, b.page))];
      } catch {
        const refused = wrongKey(address, '');
        throw refused.status === 429 ? refused : new Refusal(400, 'Invalid, expired or used invitation.');
      }
    }
    const panel = options.auth.panel(/^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '');
    if (!panel) throw wrongKey(address, 'Pair this panel again.');
    const allow = (scope: 'read' | 'decide' | 'ask') => {
      if (!panel.scopes.includes(scope)) throw new Refusal(403, 'This panel may not do that.');
      if (over(panel.id, scope)) throw new Refusal(429, 'Too many requests. Wait a minute.');
    };
    if (route === 'GET /api/panel') {
      allow('read');
      return [200, await status()];
    }
    if (route === 'GET /api/panel/approvals') {
      allow('read');
      const cards = await store.approvals(5);
      return [200, { cards: cards.map((a) => panelCard(a, panel, options, Date.now())) }];
    }
    const card = /^POST \/api\/panel\/approvals\/([a-f0-9-]{1,64})$/.exec(route)?.[1];
    if (card) {
      allow('decide');
      return [200, await decide(card, panel, await read())];
    }
    if (route === 'POST /api/panel/ask') {
      allow('ask');
      return [200, await ask(panel, await read(), res)];
    }
    throw new Refusal(403, 'Not for a panel.');
  };

  const server = createServer(
    {
      ...options.tls,
      // The small boards this link is for have no TLS 1.3; of 1.2 only the suites with forward secrecy and AEAD.
      minVersion: 'TLSv1.2',
      ciphers: 'TLS_AES_256_GCM_SHA384:TLS_AES_128_GCM_SHA256:TLS_CHACHA20_POLY1305_SHA256:ECDHE+AESGCM:ECDHE+CHACHA20',
      handshakeTimeout: 10_000,
      headersTimeout: 10_000,
      requestTimeout: 15_000,
      keepAliveTimeout: 15_000,
      maxHeaderSize: 4096,
    },
    (req, res) => {
      const send = (code: number, value: object) => {
        // Node may have answered a request that came too slowly.
        if (res.destroyed || res.headersSent) return;
        res.writeHead(code, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
          ...(code === 429 ? { 'Retry-After': '60' } : {}),
          ...(code === 413 ? { Connection: 'close' } : {}),
        });
        res.end(JSON.stringify(value));
      };
      answer(req, res).then(
        ([code, value]) => send(code, value),
        (e: unknown) =>
          e instanceof Refusal ? send(e.status, { error: e.message }) : send(503, { error: 'NERV cannot answer now.' }),
      );
    },
  );
  server.maxConnections = 16;
  server.on('connection', (socket: Socket) => {
    if (!panelAddress(socket.remoteAddress)) socket.destroy();
  });
  return server;
}

/** Opens the listener on every IPv4 address of this machine; the port it got. */
export const listenPanel = (server: Server, port: number): Promise<number> =>
  new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      server.off('error', reject);
      done((server.address() as AddressInfo).port);
    });
  });
