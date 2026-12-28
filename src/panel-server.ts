/**
 * F-011-T08: the panel link, for a small screen on the home Wi-Fi (docs/decisions/native-approvals.md, "Panels"). The
 * only listener of NERV that opens on the network, and only while config has `panel`. It is its own server and not more
 * routes of `makeServer`: it knows a panel's key and nothing else (no admin token, session, companion, page or socket),
 * and answers the operations below. Its answers are short plain text without secrets or folders of this machine.
 */
import type { RegistryPort } from './kaji-link.ts';
import { unknownRoute } from './chosen-route.ts';
import { isMisatoRoute } from './misato-routes.ts';
import { offeredRoutes } from './offered-routes.ts';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage } from 'node:http';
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
import { PanelQuestion, panelQuestion, QUESTION } from './panel-question.ts';
import { privateIpv4 } from './printer-lan.ts';
import type { PrinterReading } from './printer-status.ts';
import { PrinterWatch } from './printer-watch.ts';
import type { QueueHealth } from './queue-idle.ts';
import { queueName } from './queue-runs.ts';
import type { StoreApi } from './runtime-api.ts';
import { body } from './server.ts';
import { workUsageStore, type UsageView } from './usage-allowance.ts';
import { panelCredit, panelUsage, readUsage } from './usage-read.ts';

const TITLE = 60;
const TEXT = 240;
const ANSWER = 300;
const MINUTE = 60_000;
/** F-011-T12: Misato's local model may take minutes; a question counts as running this long, and its answer is kept as long again. */
const KEEP = 10 * MINUTE;
/** Per panel and minute; wrong keys count per address. */
const LIMITS = { read: 60, decide: 10, ask: 6, stop: 10, queue: 10, 'wrong key': 10 };
/** F-011-T17: how long the number a panel gets with its queues is good for an order; after it the panel reads them again. */
const ORDER_MS = MINUTE;
/** F-011-T09: a new key needs the owner at this computer, so a panel says this long before that its own ends. */
const KEY_SOON_S = 5 * 86_400;

export interface PanelOptions {
  auth: NativeAuth;
  tls: { key: Buffer; cert: Buffer };
  settings: () => { language: DateLanguage; timeZone: string };
  /** NERV's data home: its path never leaves in an answer. */
  home: string;
  onAttack?: (detail: string) => void;
  /** Told each queue a panel paused, stopped or resumed. */
  onControl?: (detail: string) => void;
  /** A line for the owner: a panel's Resume started work with no card. */
  onResume?: (message: string) => void;
  /** The work-usage store with the agents' allowances. */
  usageStore?: string;
  /** Reads the printer once, however long that takes; without it the panel gets no printer. */
  printer?: () => Promise<PrinterReading>;
  /** The panel waits 20 seconds at most in one request. */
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

/** The connections one address may hold at once; a panel needs one or two. */
const PER_ADDRESS = 4;

/** Only this machine and the private IPv4 ranges: a router that forwards the port opens nothing. */
export const panelAddress = (address = ''): boolean => address.startsWith('127.') || privateIpv4(address);

/**
 * Any character but those that surely show and read left to right: Latin letters, the usual signs, emoji (U+FE0F right
 * after one only makes it a picture), one space or line break. A list of what hides would never be complete.
 */
const UNSURE =
  /(?![\n -~\u00a1-\u00ac\u00ae-\u00ff\u2010-\u2027\u2030-\u205e\u20ac\u2122\u2190-\u21ff\u2212\u2248\u2260\u2264\u2265]|\p{Script=Latin}|(?=\P{C})\p{Extended_Pictographic}|(?<=\p{Extended_Pictographic})\ufe0f)[^]/u;
/** Space the panel would shorten: more than one, but for an empty line. */
const SPACES = /[^\S\n]\s|\n[^\S\n]|\n{3}/u;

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
  // What the owner cannot judge: a hidden secret, NERV's own data, space that is shortened, a character that may not show.
  const all = text.length <= max && !SPACES.test(text) && !UNSURE.test(text);
  return { text: cut, whole: fits && all && shown === text && !text.includes(home) };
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
    card.outside !== undefined ||
    // B-598: the card's secret was hidden when it was kept, so the text alone does not say that one is there.
    JSON.stringify(card.args).includes('[redacted]')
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

/** F-011-T09: what a queue takes after the owner's control on it, and the scope each needs; Remove stays the page's. */
const QUEUE_SCOPES = { pause: 'queues', stop: 'queues', resume: 'resume' } as const;
type PanelQueueAction = keyof typeof QUEUE_SCOPES;
const TAKES: Record<'none' | 'paused' | 'stopped', PanelQueueAction[]> = {
  none: ['pause', 'stop'],
  paused: ['stop', 'resume'],
  stopped: ['resume'],
};
/** `known` false: NERV has not looked at its queues yet, as just after a start; the zeros then say nothing. */
type QueueCounts = Record<'running' | 'waiting' | 'stopped', number> & { known: boolean };
const queueState = (state: QueueHealth['state']): 'running' | 'waiting' | 'stopped' =>
  state === 'working' ? 'running' : state === 'paused' || state === 'stopped' ? 'stopped' : 'waiting';

/** The queues by number, without what they work on; null when NERV does not know them, as before its first look. */
function panelQueues(store: StoreApi, panel: PanelClient) {
  const health = store.queueHealth?.() ?? [];
  if (!health.length || !store.queueControls) return null;
  const controls = store.queueControls();
  return health.flatMap(({ queue, state }) => {
    const own = controls.find((c) => c.queue === queue);
    if (own?.removed) return [];
    const control = own?.control ?? null;
    const can = TAKES[control ?? 'none'].filter((action) => panel.scopes.includes(QUEUE_SCOPES[action]));
    return [{ queue, state: queueState(state), control, since: own?.since ?? null, can }];
  });
}

/** F-011-T12: a whole question about the queues or the approvals, which NERV's own numbers answer without a model. */
export function quickAnswer(question: string, now: { approvals: number; queues: QueueCounts }): string | undefined {
  const words = question
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  const { running, waiting, stopped, known } = now.queues;
  const n = now.approvals;
  if (
    /^(quante code ((ci )?sono (attive|in corso|ferme|in attesa)|ci sono|lavorano|girano)( (ora|adesso))?|come (vanno|stanno) le code|come va la coda|a che punto (sono|stanno) le code)$/.test(
      words,
    )
  )
    return !known
      ? 'NERV non ha ancora guardato le code. Riprova tra poco.'
      : `Code: ${running} al lavoro, ${waiting} in attesa, ${stopped} ${stopped === 1 ? 'ferma' : 'ferme'}.`;
  if (/^(how many queues (are there|are (running|active|waiting|stopped)|run)( now)?|how are the queues)$/.test(words))
    return !known
      ? 'NERV has not looked at its queues yet. Try again soon.'
      : `Queues: ${running} running, ${waiting} waiting, ${stopped} stopped.`;
  if (
    /^(che )?cosa (mi aspetta|aspetta me|tocca a me|devo approvare)$|^quante approvazioni (ci sono|mi aspettano)$/.test(
      words,
    )
  )
    return n === 0
      ? 'Niente aspetta la tua approvazione.'
      : n === 1
        ? '1 scheda aspetta te.'
        : `${n} schede aspettano te.`;
  if (
    /^(what is|what s|whats) waiting (for|on) me$|^what needs me$|^how many approvals are (there|waiting)$/.test(words)
  )
    return n === 0
      ? 'Nothing waits for your approval.'
      : n === 1
        ? '1 card waits for you.'
        : `${n} cards wait for you.`;
  return undefined;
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

export function makePanelServer(
  store: StoreApi & { kaji?: Pick<RegistryPort, 'main'> },
  options: PanelOptions,
): Server {
  const waitMs = options.waitMs ?? 18_000;
  const counts = new Map<string, { since: number; n: number }>();
  /** The last question of each panel. */
  const asked = new Map<string, PanelQuestion>();
  /** F-011-T17: the numbers not used yet, each for one order of one panel. A restart ends them all. */
  const orders = new Map<string, { panel: string; ends: number }>();
  let last: { at: number; approvals: number; queues: QueueCounts } | undefined;

  let usage: { at: number; view: UsageView | null } | undefined;
  const watch = options.printer && new PrinterWatch(options.printer);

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
      const health = store.queueHealth?.() ?? [];
      const queues = { running: 0, waiting: 0, stopped: 0, known: health.length > 0 };
      for (const { state } of health) queues[queueState(state)]++;
      last = { at: Date.now(), approvals, queues };
    } catch (e) {
      // NERV is busy: the last reading, whose age says so.
      if (!last) throw e;
    }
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
      ...(watch?.view() ?? { printer: null, printerState: null }),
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

  /** The queues, and for a panel that may order the number its next order carries. */
  const shownQueues = (panel: PanelClient) => {
    const queues = panelQueues(store, panel);
    if (!panel.scopes.some((s) => s === 'queues' || s === 'resume')) return { queues };
    const now = Date.now();
    for (const [number, o] of orders) if (now >= o.ends) orders.delete(number);
    const order = randomBytes(8).toString('hex');
    orders.set(order, { panel: panel.id, ends: now + ORDER_MS });
    return { queues, order };
  };

  /**
   * F-011-T17: `order` is the number this panel got with the queues; it is used up here, also by an order refused below.
   * `control` and `since` are what the panel showed: a queue the owner paused, stopped or resumed since is left as it is,
   * and an order kept from before is not taken again after another resume and pause.
   */
  const control = async (queue: number, panel: PanelClient, b: Record<string, unknown>) => {
    const { action, control: shown, since, order } = b;
    if (!Object.hasOwn(b, 'order'))
      throw new Refusal(400, "This panel's program is older than NERV. Update it to pause or resume queues.");
    if (
      Object.keys(b).sort().join() !== 'action,control,order,since' ||
      typeof order !== 'string' ||
      (action !== 'pause' && action !== 'stop' && action !== 'resume') ||
      (shown !== null && shown !== 'paused' && shown !== 'stopped') ||
      (since !== null && typeof since !== 'string')
    )
      throw new Refusal(400, 'Give action (pause, stop or resume), and control, since and order as shown.');
    const given = orders.get(order);
    if (given?.panel !== panel.id || Date.now() >= given.ends)
      throw new Refusal(409, 'This order was sent before or is too old. Look at the queue again.');
    orders.delete(order);
    if (!panel.scopes.includes(QUEUE_SCOPES[action])) throw new Refusal(403, 'This panel may not do that.');
    const now = panelQueues(store, panel)?.find((q) => q.queue === queue);
    if (!store.queueControl || !now || now.control !== shown || now.since !== since || !now.can.includes(action))
      throw new Refusal(409, 'This queue changed. Look at it again.');
    await store.queueControl(queue, action);
    options.onControl?.(`${panel.id}: ${action} of queue ${queue}`);
    if (action === 'resume') {
      const name = line(panel.label, TITLE, options.home).text;
      options.onResume?.(
        options.settings().language === 'it'
          ? `${queueName(queue)} è stata ripresa dal pannello "${name}".`
          : `${queueName(queue)} was resumed from the panel "${name}".`,
      );
    }
    return { ok: true };
  };

  const ask = async (panel: PanelClient, b: Record<string, unknown>): Promise<[number, object]> => {
    const wanted = panelQuestion(b);
    if (!wanted) throw new Refusal(400, `Give a question of up to ${QUESTION} characters, not a command.`);
    const { question, route } = wanted;
    if (route !== undefined && !isMisatoRoute(route))
      return [200, { answer: unknownRoute(options.settings().language) }];
    for (const [id, a] of asked) if (Date.now() - a.at >= KEEP) asked.delete(id);
    const busy = () => {
      const last = asked.get(panel.id);
      if (last?.open) throw new Refusal(429, 'One question at a time.');
    };
    busy();
    if (quickAnswer(question, { approvals: 0, queues: { running: 0, waiting: 0, stopped: 0, known: false } })) {
      // Never from an old reading: then Misato is asked, who looks herself.
      const now = await status().catch(() => null);
      if (now && now.ageMs < MINUTE) return [200, { answer: quickAnswer(question, now) }];
      // The status took a moment: another question may have come in it.
      busy();
    }
    if (!store.chat) throw new Refusal(503, 'Misato cannot answer now.');
    const mine = new PanelQuestion(question.trim(), route);
    asked.set(panel.id, mine);
    // It goes on when the panel hangs up: a small screen may sleep, and fetches the answer later.
    const chat = (async () =>
      store.chat!(mine.question, `panel:${panel.id.replaceAll('-', '').slice(0, 30)}`, {
        // Heard by a microphone, perhaps not the owner's: such words never pause a print by themselves (F-087-T16).
        quoted: true,
        stop: mine.stop,
      }))()
      .then((said) => {
        const it = options.settings().language === 'it';
        const text =
          said.question?.text ??
          said.reply ??
          (said.waiting.length ? (it ? 'Serve la tua approvazione.' : 'This needs your approval.') : undefined);
        if (said.error || !(said.question?.text ?? said.reply)) delete mine.by;
        if (said.sortieId) mine.sortie = said.sortieId.slice(0, 8);
        mine.answer = text ? line(text, ANSWER, options.home).text : null;
      })
      .catch(() => {
        mine.answer = null;
      })
      // The answer is kept from when it came, however long it took.
      .finally(() => {
        mine.at = Date.now();
      });
    await within(chat, waitMs);
    return answered(mine);
  };

  /** F-011-T18: only the question this panel asked and that is still open. */
  const stop = async (panel: PanelClient, b: Record<string, unknown>) => {
    if (Array.isArray(b) || Object.keys(b).length) throw new Refusal(400, 'This stops your own question: send {}.');
    const mine = asked.get(panel.id);
    if (!mine?.open) throw new Refusal(404, 'No open question.');
    if (!store.spear) throw new Refusal(503, 'NERV cannot stop it now.');
    await mine.takeBack((id, reason) => store.spear!(id, reason, true), `panel:${panel.id}`);
    return { ok: true };
  };

  /** 200 with the answer, 202 while Misato is at it, 503 when she could not, 404 without a question. */
  const answered = (mine?: PanelQuestion): [number, object] => {
    if (!mine || mine.stop.signal.aborted || Date.now() - mine.at >= KEEP) throw new Refusal(404, 'No question.');
    if (mine.answer === null) throw new Refusal(503, 'Misato cannot answer now.');
    if (mine.answer === undefined) return [202, { thinking: true }];
    return [
      200,
      { answer: mine.answer, ...(mine.sortie ? { sortie: mine.sortie } : {}), ...(mine.by ? { by: mine.by } : {}) },
    ];
  };

  const answer = async (req: IncomingMessage): Promise<[number, object]> => {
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
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
    const panel = options.auth.panel(token);
    if (!panel) throw wrongKey(address, 'Pair this panel again.');
    // The owner may withdraw the panel while its request is still coming in.
    const sent = async () => {
      const value = await read();
      if (!options.auth.panel(token)) throw new Refusal(401, 'Pair this panel again.');
      return value;
    };
    const allow = (scope: 'read' | 'decide' | 'ask' | 'queue') => {
      // Which of the two queue scopes a request needs, its action says.
      const has = scope === 'queue' ? ['queues', 'resume'] : [scope];
      if (!panel.scopes.some((s) => has.includes(s))) throw new Refusal(403, 'This panel may not do that.');
      if (over(panel.id, scope)) throw new Refusal(429, 'Too many requests. Wait a minute.');
    };
    if (route === 'GET /api/panel') {
      allow('read');
      const endsInS = Math.max(0, Math.floor((panel.expires - Date.now()) / 1000));
      const routes = panel.scopes.includes('ask')
        ? { routes: await offeredRoutes(options.home, store.kaji?.main).catch(() => []) }
        : {};
      return [200, { ...(await status()), ...routes, key: { endsInS, soon: endsInS <= KEY_SOON_S } }];
    }
    if (route === 'GET /api/panel/queues') {
      allow('read');
      return [200, shownQueues(panel)];
    }
    const queue = /^POST \/api\/panel\/queues\/([1-8])$/.exec(route)?.[1];
    if (queue) {
      allow('queue');
      return [200, await control(Number(queue), panel, await sent())];
    }
    if (route === 'GET /api/panel/approvals') {
      allow('read');
      const cards = await store.approvals(5);
      return [200, { cards: cards.map((a) => panelCard(a, panel, options, Date.now())) }];
    }
    const card = /^POST \/api\/panel\/approvals\/([a-f0-9-]{1,64})$/.exec(route)?.[1];
    if (card) {
      allow('decide');
      return [200, await decide(card, panel, await sent())];
    }
    if (route === 'POST /api/panel/ask') {
      allow('ask');
      return ask(panel, await sent());
    }
    if (route === 'POST /api/panel/stop') {
      if (!panel.scopes.includes('ask')) throw new Refusal(403, 'This panel may not do that.');
      if (over(panel.id, 'stop')) throw new Refusal(429, 'Too many requests. Wait a minute.');
      return [200, await stop(panel, await sent())];
    }
    if (route === 'GET /api/panel/answer') {
      if (!panel.scopes.includes('ask')) throw new Refusal(403, 'This panel may not do that.');
      allow('read');
      return answered(asked.get(panel.id));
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
      // Node looks for connections past these times every 30 seconds unless told.
      connectionsCheckingInterval: 2000,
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
      answer(req).then(
        ([code, value]) => send(code, value),
        (e: unknown) =>
          e instanceof Refusal ? send(e.status, { error: e.message }) : send(503, { error: 'NERV cannot answer now.' }),
      );
    },
  );
  server.maxConnections = 16;
  // One device on the network cannot take every connection from the panels.
  const held = new Map<string, number>();
  server.on('connection', (socket: Socket) => {
    const address = socket.remoteAddress ?? '';
    const mine = held.get(address) ?? 0;
    if (!panelAddress(address) || mine >= PER_ADDRESS) return void socket.destroy();
    held.set(address, mine + 1);
    socket.once('close', () => {
      const left = held.get(address)! - 1;
      if (left) held.set(address, left);
      else held.delete(address);
    });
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
