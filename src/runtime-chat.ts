import { openedFor, spearedReply, type ChatOptions, type ChatStop, type LoopOptions } from './chat-options.ts';
import { keptRoute, notLocalWhy, otherBaseWhy } from './chosen-route.ts';
import { channelIsFresh, type ChannelState } from './channel-state.ts';
import {
  helpText,
  noticeSetting,
  noticesText,
  readCommand,
  unknownNoticeSetting,
  statusText,
  type StatusBase,
} from './chat-command.ts';
import { builtinPackRegistry, type PackRegistry } from './packs.ts';
import { withContext, wordsIfLong } from './comms-view.ts';
import { ownerLanguage, readConfig, setNoticeLevel } from './config.ts';
import { cutText } from './chat-secrets.ts';
import { hides, type SortieEvent } from './events.ts';
import { ItemChat } from './item-chat.ts';
import { CHAT_PAGE_FEATURE, type BaseHealth, type RegistryPort } from './kaji-link.ts';
import { aloneLine, requestLanguage, type Step, type Turn } from './misato.ts';
import { DEFAULT_OPERATOR_NAME, type OperatorDirectory, type OperatorResolution } from './operator-directory.ts';
import { DEFAULT_NOTICE_SETTING } from './notice-levels.ts';
import { createHash } from 'node:crypto';
import {
  pauseChoice,
  printerCommand,
  printerControlText,
  printerControlWords,
  printerName,
  whichPrinterCommand,
} from './printer-control.ts';
import { isPrinterStatusAsk } from './printer-status.ts';
import type { PausedPrinter } from './store-sorties.ts';
import type { PrinterControl } from './printer-control.ts';
import type { ProcessClient } from './process-client.ts';
import type { RequestQueue } from './request-queue.ts';
import { RpcFault } from './rpc.ts';
import type { ChatReply, LogVerbosity } from './runtime-api.ts';
import { askedWhy, explainRecord } from './why.ts';
import type { StepTokens } from './run-trace.ts';

export type ChatNoteKind =
  | 'misato.request'
  | 'misato.context.error'
  | 'misato.step'
  | 'misato.waiting'
  | 'misato.consult'
  | 'pilot.unmatched'
  | 'skill.applied'
  | 'skill.refused'
  | 'kaji.forwarded'
  | 'kaji.answered'
  | 'misato.print-route';

/** B-436-T10: the request ended before anything ran; the message is for the owner. */
class NotStarted extends Error {}
const notStartedText = (language: 'en' | 'it') =>
  language === 'it'
    ? 'NERV era troppo occupato e non ha iniziato questa richiesta. Non è stato fatto niente: inviala di nuovo.'
    : 'NERV was too busy and did not start this request. Nothing was done: send it again.';

export interface RuntimeChatHost {
  readonly nervous: ProcessClient;
  readonly home?: string;
  readonly kaji: RegistryPort;
  readonly requestQueue: RequestQueue;
  readonly operatorDirectoryState: OperatorDirectory;
  getDispatch():
    | ((
        message: string,
        conversation: string | undefined,
        before: (base: { id: string; name: string }) => Promise<void>,
        about?: string,
      ) => Promise<(ChatReply & { base?: { id: string; name: string }; refused?: boolean }) | undefined>)
    | undefined;
  peerHasFeature?(baseId: string, feature: string): boolean;
  bases(): Promise<StatusBase[]>;
  baseHealth(): Promise<BaseHealth>;
  channelState(): ChannelState;
  /** F-110-T04: the Telegram freshness window, from the saved setting. */
  channelFreshMs(): number;
  /** F-102-T02: "aspetta"/"wait" postpones an announced automatic update; undefined when nothing is scheduled. */
  updatePostpone?(text: string): { postponed: boolean; reply?: string } | undefined;
  /** Delivers a proactive notice line (e.g. an expired cooking timer) into the owner's inbox. */
  notice?(message: string): Promise<void>;
  packRegistry?: PackRegistry;
  /** F-143-T03: reads Hobo's places through the owner's read grant. */
  toolsProcess?(): ProcessClient;
  resolveOperator(query: string, opts: { excludeSelf?: boolean }): Promise<OperatorResolution>;
  loop(sortieId: string, request: string, steps: Step[], context: Turn[], opts?: LoopOptions): Promise<ChatReply>;
  /** F-087-T16: pauses the print on the owner's own words, without a card. */
  pausePrinter(words: string, conversation?: string, id?: string): Promise<PausedPrinter & { control: PrinterControl }>;
}

/**
 * Chat entry point, command handling, clarification history, and sortie note/record helpers
 * extracted from Runtime (F-095-T03).
 */
export class RuntimeChat {
  private readonly host: RuntimeChatHost;
  /** F-056-T03: per-conversation trace verbosity set via /log. */
  private readonly logLevels = new Map<string, LogVerbosity>();

  /** F-087-T16: the answers to pause requests by request id: a request sent again gets the same one. */
  private readonly pauses = new Map<string, Promise<ChatReply>>();
  /** F-087-T16: a pause phrase written as a question, or while a question was open: the owner is asked once. */
  private readonly pauseAsked = new Map<string, { words: string; until: number; open: boolean }>();

  private readonly items: ItemChat;

  constructor(host: RuntimeChatHost) {
    this.host = host;
    this.items = new ItemChat(host);
  }

  logLevel(conversation?: string): LogVerbosity {
    return this.logLevels.get(conversation ?? 'cli') ?? 'conversation';
  }

  /** B-605: whether these spoken words are a whole command of this conversation's open cooking session. */
  handsFree(message: string, conversation?: string): boolean {
    const packs = this.host.home ? readConfig(this.host.home).packs : undefined;
    return (this.host.packRegistry ?? builtinPackRegistry).handsFree(message, conversation ?? 'cli', packs);
  }

  chat(message: string, conversation?: string, options?: ChatOptions): Promise<ChatReply> {
    if (readCommand(message)) return this.chatOnce(message, conversation);
    // F-087-T16: only here, where the owner's own message comes in, and before any queue or model.
    const key = conversation ?? 'cli';
    const own = !options?.quoted && !key.startsWith('kaji:');
    const request = options?.requestId ? `${key} ${options.requestId}` : undefined;
    const answered = request ? this.pauses.get(request) : undefined;
    if (answered) return answered;
    const asked = own ? this.pauseAsked.get(key) : undefined;
    if (own) this.pauseAsked.delete(key);
    const choice = asked && asked.until > Date.now() ? pauseChoice(message, asked.open) : undefined;
    if (choice === 'answer') message = asked!.words;
    const command = printerCommand(message);
    // A resume goes on as a request, but only the owner's own: anyone else's gets the fixed refusal here.
    if (
      choice !== 'answer' &&
      (choice === 'pause' || (command === 'resume' ? !own : command !== undefined && command !== 'which'))
    ) {
      // Confirmed: his words as a statement, for the store, which reads them again.
      const reply = this.pausePrinter(
        choice ? asked!.words.replaceAll('?', '') : message,
        conversation,
        own,
        !!choice,
        request,
      );
      if (request) {
        this.pauses.set(request, reply);
        if (this.pauses.size > 200) this.pauses.delete(this.pauses.keys().next().value!);
      }
      return reply;
    }
    const signal = options?.stop?.signal ?? options?.signal;
    return this.host.requestQueue.enqueue({
      ...(options?.requestId ? { id: options.requestId } : {}),
      conversation: key,
      title: cutText(message, 500),
      ...(signal ? { signal } : {}),
      ...(options?.onQueued ? { onQueued: options.onQueued } : {}),
      ...(options?.onPositionChange ? { onPositionChange: options.onPositionChange } : {}),
      run: () => this.chatOnce(message, conversation, options?.about, options?.stop),
    });
  }

  /**
   * F-087-T16: the owner's "metti in pausa la stampa": done at once, answered with what the printer confirmed. `own`: he
   * wrote it here himself. `chosen`: he already said he means now, not the answer to the open question.
   */
  private async pausePrinter(
    message: string,
    conversation: string | undefined,
    own: boolean,
    chosen: boolean,
    request: string | undefined,
  ): Promise<ChatReply> {
    const language = requestLanguage(message, [], ownerLanguage(this.host.home));
    const words = printerControlWords(language);
    const config = this.host.home ? readConfig(this.host.home) : undefined;
    const name = printerName(config);
    const said = (reply: string): ChatReply => ({ command: true, sortieId: '', reply, steps: [], waiting: [] });
    if (printerCommand(message) === 'stop') return said(`${name}${words.stop}`);
    if (!own) return said(`${words.not[printerCommand(message) === 'resume' ? 'resume' : 'pause']} ${words.typed}`);
    const key = conversation ?? 'cli';
    if (!chosen) {
      const open = !!(await this.host.nervous.call('misato.question', { conversation: key }).catch(() => null));
      if (open || printerCommand(message) === 'pause?') {
        this.pauseAsked.set(key, { words: message, until: Date.now() + 5 * 60_000, open });
        return said(open ? words.now : words.sure);
      }
    }
    const id = request ? createHash('sha256').update(request).digest('hex').slice(0, 32) : undefined;
    const done = await this.host.pausePrinter(message, conversation, id);
    const { sortieId, actionId, outcome, reason, error, control } = done;
    const timeZone = config?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const reply = `${name}${printerControlText('pause', control, language, { now: new Date(), timeZone })}`;
    if (!sortieId) return said(reply);
    const steps: Step[] = [];
    const step = { tool: 'printer.pause', args: {}, outcome, reason, ...(error ? { error } : { result: control }) };
    const status = control.state === 'UNKNOWN' || control.state === 'REFUSED' ? 'failed' : 'done';
    // The command is over: a failed note never hides what the printer said.
    await this.record(sortieId, steps, step, actionId).catch(() => undefined);
    await this.host.nervous.call('sorties.finish', { sortieId, status, reply }).catch(() => undefined);
    return { sortieId, reply, steps, waiting: [] };
  }

  /** B-436-T10: a request NERV was too busy to start is answered as that, and nothing of it stays open. */
  async chatOnce(message: string, conversation?: string, about?: string, stop?: ChatStop): Promise<ChatReply> {
    try {
      return await this.answerOnce(message, conversation, about, stop);
    } catch (e) {
      if (e instanceof NotStarted) return { sortieId: '', error: e.message, steps: [], waiting: [] };
      throw e;
    }
  }

  /**
   * A step before anything runs: when the nervous process does not answer it, the request has not started. `opened` is
   * the request's sortie, or a call that opens it: it is closed as failed, also when it opens after its time was over.
   */
  private async first<T>(message: string, step: Promise<T>, opened?: string): Promise<T> {
    try {
      return await step;
    } catch (e) {
      if (!(e instanceof RpcFault) || (e.code !== -32001 && e.code !== -32004)) throw e;
      const reply = notStartedText(requestLanguage(message, [], ownerLanguage(this.host.home)));
      // Not waited for: the nervous process may still be busy, and it does this in its turn.
      void Promise.resolve(opened === 'opens' ? e.late : opened)
        .then((sortieId) =>
          sortieId ? this.host.nervous.call('sorties.finish', { sortieId, status: 'failed', reply }) : undefined,
        )
        .catch(() => undefined);
      throw new NotStarted(reply);
    }
  }

  private open(message: string): Promise<string> {
    const call = this.host.nervous.call('sorties.open', { title: cutText(message, 500), source: 'misato' });
    return this.first(message, call as Promise<string>, 'opens');
  }

  /** `about` goes to Misato's planner with the words; every fixed phrase, the ledger's text and an answer are the words alone. */
  private async answerOnce(
    message: string,
    conversation?: string,
    about?: string,
    stop?: ChatStop,
  ): Promise<ChatReply> {
    const spear = (params: { id: string; reason: string }) => this.host.nervous.call('sorties.spear', params);
    // The owner's "aspetta"/"wait" for an announced update is answered here; with nothing scheduled it is ordinary chat.
    const postponed = this.host.updatePostpone?.(message);
    if (postponed?.postponed && postponed.reply)
      return { command: true, sortieId: '', reply: postponed.reply, steps: [], waiting: [] };
    const command = readCommand(message);
    if (command) {
      const it = requestLanguage(message, [], ownerLanguage(this.host.home)) === 'it';
      const lang: 'en' | 'it' = it ? 'it' : 'en';
      let reply: string;
      if (command.name === 'status') {
        let bases: StatusBase[] = await this.host.bases();
        if (!bases.length) {
          const base = this.host.home ? readConfig(this.host.home).base : { id: 'LOCAL', name: 'This base' };
          const health = await this.host.baseHealth();
          const channel = this.host.channelState();
          bases = [
            {
              baseId: base.id,
              name: base.name,
              self: true,
              online: true,
              health,
              channel,
              channelFresh: channelIsFresh(channel, Date.now(), this.host.channelFreshMs()),
            },
          ];
        }
        reply = statusText(bases, command.target, lang);
      } else if (command.name === 'bases') {
        const bases = await this.host.bases();
        reply = bases.length
          ? bases
              .map((b) => `${b.baseId} · ${b.name} (${b.online ? 'online' : 'offline'}${b.self ? ', self' : ''})`)
              .join('\n')
          : it
            ? 'Nessuna base registrata.'
            : 'No enrolled bases.';
      } else if (command.name === 'cards') {
        const pending = (await this.host.nervous.call('approvals.pending', { limit: 10 })) as {
          id: string;
          card: { tool: string; pattern: string };
        }[];
        reply = pending.length
          ? pending.map((a) => `${a.id.slice(0, 8)} · ${a.card.tool} (${a.card.pattern})`).join('\n')
          : it
            ? 'Nessuna scheda in attesa.'
            : 'No pending approval cards.';
      } else if (command.name === 'reminders') {
        const list = (await this.host.nervous.call('reminders.pending')) as {
          title: string;
          due: string;
          dueLocal?: string;
        }[];
        reply = list.length
          ? list.map((r) => `${r.dueLocal ?? r.due} · ${r.title}`).join('\n')
          : it
            ? 'Nessun promemoria in attesa.'
            : 'No pending reminders.';
      } else if (command.name === 'why') {
        const ref = command.target
          ? (askedWhy('why ' + command.target) ??
            (/^[0-9a-f]{4,36}$/i.test(command.target) ? command.target.toLowerCase() : undefined))
          : undefined;
        if (!ref) {
          reply = it ? 'Specifica un riferimento, es. /why S-1A2B.' : 'Specify a reference, e.g. /why S-1A2B.';
        } else {
          const found = (await this.host.nervous.call('sorties.explain', { ref })) as Parameters<
            typeof explainRecord
          >[0];
          reply = explainRecord(
            found,
            ref,
            lang,
            this.host.home ? readConfig(this.host.home).timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone,
          );
        }
      } else if (command.name === 'brief') {
        const cfg = this.host.home ? readConfig(this.host.home) : undefined;
        const at = cfg?.brief?.at ?? '08:00';
        const tz = cfg?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        const history = (await this.host.nervous
          .call('dashboard.history', { since: new Date(0).toISOString() })
          .catch(() => null)) as { brief?: { message: string; created: string } | null } | null;
        const scheduleLine = it ? `Brief programmato alle ${at} (${tz}).` : `Brief scheduled at ${at} (${tz}).`;
        reply = history?.brief?.message
          ? `${scheduleLine}\n\n${history.brief.message}`
          : `${scheduleLine} ${it ? 'Nessun brief recente.' : 'No recent brief.'}`;
      } else if (command.name === 'pilots') {
        const pilots = this.host.home ? (readConfig(this.host.home).pilots ?? []) : [];
        reply = pilots.length
          ? pilots.map((p) => `${p.id} · ${p.name} (${p.stage})`).join('\n')
          : it
            ? 'Nessun pilota specialistico configurato.'
            : 'No specialist pilots configured.';
      } else if (command.name === 'spear') {
        const list = ((await this.host.nervous.call('sorties.list', { limit: 20 }).catch(() => [])) ?? []) as {
          id: string;
          title: string;
          status: string;
        }[];
        const active = list.filter((s) => s.status === 'open' || s.status === 'waiting');
        const wanted = command.target?.trim().replace(/^s-/i, '').toLowerCase();
        const target = wanted
          ? active.find((s) => s.id.toLowerCase() === wanted || s.id.toLowerCase().startsWith(wanted))
          : active[0];
        if (!target) {
          reply = it ? 'Nessuna sortita attiva o in attesa da fermare.' : 'No active or waiting sortie to stop.';
        } else {
          const ref = `S-${target.id.slice(0, 4).toUpperCase()}`;
          reply = it ? `Conferma Spear per ${ref} (${target.title}).` : `Confirm Spear for ${ref} (${target.title}).`;
          return {
            command: true,
            sortieId: '',
            reply,
            confirmSpear: { sortieId: target.id, ref, goal: target.title },
            steps: [],
            waiting: [],
          };
        }
      } else if (command.name === 'log') {
        const level = command.target?.toLowerCase();
        if (level === 'conversation' || level === 'steps' || level === 'all') {
          const key = conversation ?? 'cli';
          this.logLevels.set(key, level);
          await this.host.nervous
            .call('sorties.open', {
              source: 'owner',
              title: `Log verbosity set to ${level} (${key})`,
            })
            .then((id) =>
              this.host.nervous.call('sorties.finish', {
                sortieId: id,
                status: 'done',
                reply: `Log verbosity set to ${level}.`,
              }),
            )
            .catch(() => {});
          reply = it ? `Dettaglio log impostato su: ${level}.` : `Log verbosity set to: ${level}.`;
          return { command: true, sortieId: '', reply, logLevel: level, steps: [], waiting: [] };
        } else {
          reply = it ? 'Usa /log conversation|steps|all.' : 'Usage: /log conversation|steps|all.';
        }
      } else if (command.name === 'notices') {
        const home = this.host.home;
        const wanted = noticeSetting(command.target);
        const say = /^\/notifiche/i.test(message.trim()) ? 'it' : lang;
        if (home && wanted) setNoticeLevel(home, wanted);
        const setting = home ? readConfig(home).notices?.telegramLevel : undefined;
        reply =
          command.target && !wanted
            ? unknownNoticeSetting(command.target, say)
            : noticesText(setting ?? DEFAULT_NOTICE_SETTING, say);
      } else {
        reply =
          (command.name === 'unknown' ? (it ? 'Comando non supportato.\n' : 'Unknown command.\n') : '') +
          helpText(lang);
      }
      return { command: true, sortieId: '', reply, steps: [], waiting: [] };
    }
    // F-083-T06 / F-083-T07: a cooking session answers from the saved recipe and manages session timers; with no session or no such recipe, it is chat.
    const packsConfig = this.host.home ? readConfig(this.host.home).packs : undefined;
    const phraseMatch = (this.host.packRegistry ?? builtinPackRegistry).resolveChatPhrase(message, packsConfig);
    if (phraseMatch && 'ambiguous' in phraseMatch) {
      const it = requestLanguage(message, [], ownerLanguage(this.host.home)) === 'it';
      const names = phraseMatch.ambiguous.join(', ');
      const reply = it
        ? `Più pacchetti corrispondono a questo messaggio (${names}). Quale vuoi usare?`
        : `Multiple packs match this message (${names}). Which one did you mean?`;
      return { command: true, sortieId: '', reply, steps: [], waiting: [] };
    }
    const packReply = await (this.host.packRegistry ?? builtinPackRegistry).handleChatMessage(
      message,
      conversation ?? 'cli',
      {
        findDocument: (query) => this.host.nervous.call('documents.find', { query }).catch(() => null),
        notice: this.host.notice,
      },
      packsConfig,
    );
    if (packReply) return { command: true, sortieId: '', reply: packReply, steps: [], waiting: [] };
    // F-143-T03, F-143-T05: finds the item the owner means, and its web images when asked, with no model.
    const itemReply = await this.items.answer(message, conversation ?? 'cli');
    if (itemReply) return itemReply;
    const key = conversation ?? 'cli';
    const addressed =
      /^(?:tell|ask)\s+([A-Za-z0-9][A-Za-z0-9._-]{0,31})(?:\s+on\s+(another\s+base|[A-Za-z0-9][A-Za-z0-9._-]{0,39}))?\b/i.exec(
        message.trim(),
      );
    if (addressed) {
      const opQuery = addressed[1]!;
      const targetBase = addressed[2];
      const excludeSelf = !!targetBase && /^another\s+base$/i.test(targetBase);
      if (
        excludeSelf ||
        opQuery.toLowerCase() === DEFAULT_OPERATOR_NAME.toLowerCase() ||
        this.host.operatorDirectoryState.hasKnownOrRetiredAlias(opQuery)
      ) {
        if (!targetBase || excludeSelf) {
          const resolution = await this.host.resolveOperator(opQuery, { excludeSelf });
          if (resolution.status !== 'resolved') {
            return { sortieId: '', reply: resolution.message, steps: [], waiting: [] };
          }
        }
      }
    }
    const question = (await this.first(message, this.host.nervous.call('misato.question', { conversation: key }))) as {
      sortieId: string;
      sequence: number;
      text: string;
      expires: string;
      forwarded?: { id: string; name: string };
    } | null;
    if (question && !question.forwarded) {
      // F-011-T20: the request keeps its route, so an answer sent as Local does not go to one that a cloud model plans.
      const kept = stop?.route === 'local' ? (await this.clarificationHistory(question.sortieId)).route : undefined;
      if (kept && kept !== 'local') {
        const error = notLocalWhy(requestLanguage(message, [question.text], ownerLanguage(this.host.home)));
        return { sortieId: question.sortieId, reply: error, error, steps: [], waiting: [] };
      }
      const claimed = await this.host.nervous.call('misato.answer', {
        conversation: key,
        sequence: question.sequence,
        text: message,
        ...(stop?.route ? { route: stop.route } : {}),
      });
      if (!claimed)
        return {
          sortieId: question.sortieId,
          error: 'The question no longer waits for an answer.',
          steps: [],
          waiting: [],
        };
      const stopped = await openedFor(stop, question.sortieId, spear);
      if (stopped) return stopped;
      const history = await this.clarificationHistory(question.sortieId);
      return this.host.loop(question.sortieId, message, history.steps, history.context, {
        answering: true,
        consult: message.trim().split(/\s+/u).length > 8,
        advice: history.advice,
        conversation: key,
        skillRequest: history.original,
        said: history.said,
        asked: question.text,
        ...(stop ? { stop } : {}),
        ...(history.route ? { route: history.route } : {}),
        ...(history.secretGone ? { secretGone: true } : {}),
        ...(await this.alone()),
      });
    }
    if (question?.forwarded && (await this.host.kaji.main?.()) !== question.forwarded.id)
      return {
        sortieId: question.sortieId,
        error:
          'The answering base is no longer the main base. The question stays waiting; this answer was not run locally.',
        steps: [],
        waiting: [],
      };
    // F-087-T16: a bare "metti in pausa" or "riprendi" may mean the print or a queue: NERV asks, and does neither.
    const prints = this.host.home ? readConfig(this.host.home).prints : undefined;
    if (!question && (prints?.printer || prints?.slicer) && printerCommand(message) === 'which') {
      const reply = whichPrinterCommand(message, requestLanguage(message, [], ownerLanguage(this.host.home)));
      return { command: true, sortieId: '', reply, steps: [], waiting: [] };
    }
    // Earlier exchanges of the same conversation (read before this request is recorded), so "yes" has its question.
    // B-175-T09: surface and record a failed misato.context read so it cannot pass for an empty conversation.
    let context: Turn[] = [];
    let contextError: string | undefined;
    let secretGone = false;
    if (conversation) {
      try {
        const turns = (await this.host.nervous.call('misato.context', { conversation })) as (Turn & {
          about?: string;
          secretGone?: true;
        })[];
        secretGone = turns.some((t) => t.secretGone);
        context = turns.map(({ about, secretGone: _, ...t }) => ({
          ...t,
          request: withContext(t.request, about ?? ''),
        }));
      } catch (err) {
        contextError = cutText(err instanceof Error ? err.message : String(err), 500) || 'misato.context failed';
        console.error(`misato.context failed for conversation ${conversation}: ${contextError}`);
      }
    }
    let contextErrorNoted = false;
    const noteContextError = async (id: string) => {
      if (!contextError || !conversation || contextErrorNoted) return;
      contextErrorNoted = true;
      await this.note(id, 'misato.context.error', { conversation, error: contextError }).catch(() => {});
    };
    // F-051: a request going to the main base is a sortie here too: opened when it leaves, closed with the answer.
    const kept = { ...(about ? { about } : {}), ...(stop?.route ? { route: stop.route } : {}) };
    const asked = { text: message, ...(conversation ? { conversation } : {}), ...kept };
    let forwarded: string | undefined;
    let forwardedAt = 0;
    const dispatch = this.host.getDispatch();
    // The page goes to the main base as its own field, with the page's own conversation. A base that does not take them
    // yet reads one text: the page goes in it, but never into a phrase that base answers word for word.
    const mainBase = dispatch ? await this.first(message, Promise.resolve(this.host.kaji.main?.())) : undefined;
    const asField = !!mainBase && !!this.host.peerHasFeature?.(mainBase, CHAT_PAGE_FEATURE);
    // F-011-T20: that base would answer by its own route, so a question for the cloud route does not leave.
    const other = stop?.route && dispatch ? (await this.alone()).alone : undefined;
    if (other) {
      const error = otherBaseWhy(other, requestLanguage(message, [], ownerLanguage(this.host.home)));
      return { sortieId: '', reply: error, error, steps: [], waiting: [] };
    }
    const fixed = printerCommand(message) !== undefined || isPrinterStatusAsk(message);
    const far = dispatch
      ? await dispatch(
          question || fixed || asField ? message : wordsIfLong(withContext(message, about ?? '')),
          asField || !conversation?.startsWith('dashboard:') ? conversation : undefined,
          async (base) => {
            forwardedAt = performance.now();
            forwarded = question?.sortieId ?? (await this.open(message));
            stop?.opened(forwarded);
            if (!question) await this.note(forwarded, 'misato.request', asked);
            await noteContextError(forwarded);
            await this.note(forwarded, 'kaji.forwarded', { base });
          },
          asField && !question ? about : undefined,
        ).catch((e: unknown) => {
          // Its sortie could not be opened: closed as not started, so nothing may run here either (B-436-T10).
          if (e instanceof NotStarted) throw e;
          return undefined;
        })
      : undefined;
    if (far) {
      if (!forwarded) return far;
      const transferMs = forwardedAt ? Math.max(0, Math.round(performance.now() - forwardedAt)) : undefined;
      await this.note(forwarded, 'kaji.answered', {
        base: far.base ?? { id: '', name: '' },
        sortieId: far.sortieId,
        ...(transferMs !== undefined ? { transferMs } : {}),
      });
      // Stopped meanwhile: the other base's answer is not written or shown here.
      const stopped = await spearedReply(this.host.nervous, forwarded, far.steps);
      if (stopped) return stopped;
      // B-021: an answer the main base turned away outright never reached its Misato: the question still waits here.
      if (question && far.refused) return { ...far, sortieId: forwarded };
      // B-021: once sent, the answer is the main base's. A late or failed reply (it may have taken the answer and moved
      // on) closes this copy like any forwarded request, so a later message is never taken as a second answer here.
      if (question)
        await this.host.nervous.call('misato.answer', {
          conversation: key,
          sequence: question.sequence,
          text: message,
        });
      if (far.question && far.reply)
        await this.host.nervous.call('misato.ask', {
          sortieId: forwarded,
          text: far.reply,
          conversation: key,
          forwarded: far.base ?? question?.forwarded,
        });
      else
        await this.host.nervous.call('sorties.finish', {
          sortieId: forwarded,
          status: far.reply ? 'done' : 'failed',
          ...(far.reply ? { reply: far.reply } : {}),
        });
      return { ...far, sortieId: forwarded };
    }
    if (question)
      return {
        sortieId: question.sortieId,
        error: 'The answering base is unavailable. The question stays waiting; this answer was not run locally.',
        steps: [],
        waiting: [],
      };
    // Not forwarded, or the main base dropped out: answered here, in the sortie already opened if there is one.
    const alone = await (forwarded ? this.alone() : this.first(message, this.alone()));
    const sortieId = forwarded ?? (await this.open(message));
    const stopped = await openedFor(stop, sortieId, spear);
    if (stopped) return stopped;
    if (!forwarded) await this.first(message, this.note(sortieId, 'misato.request', asked), sortieId);
    await noteContextError(sortieId);
    // B-004: "why S-1A2B …?" is answered from the ledger, never by the model (which has no tool to read it and guessed).
    const ref = askedWhy(message);
    if (ref) {
      const found = (await this.host.nervous.call('sorties.explain', { ref })) as Parameters<typeof explainRecord>[0];
      const language = requestLanguage(
        message,
        context.map((t) => t.request),
        ownerLanguage(this.host.home),
      );
      const record = explainRecord(found, ref, language, Intl.DateTimeFormat().resolvedOptions().timeZone);
      const reply = alone.alone ? `${aloneLine(language, alone.alone)}\n\n${record}` : record;
      await this.host.nervous.call('sorties.finish', { sortieId, status: 'done', reply });
      return { sortieId, reply, steps: [], waiting: [] };
    }
    return this.host.loop(sortieId, message, [], context, {
      consult: true,
      conversation: key,
      ...(about ? { about } : {}),
      ...(secretGone ? { secretGone } : {}),
      ...alone,
      ...(stop ? { stop } : {}),
    });
  }

  /**
   * B-537 (F-016-T12): the main base's name when it is another one, so the loop reads and answers but changes nothing.
   * Empty on the main base and on a NERV with none; read from the registry, so no `coordinator_state` row is needed.
   */
  async alone(): Promise<{ alone?: string }> {
    const main = await this.host.kaji.main?.();
    if (!main || !this.host.home || main === readConfig(this.host.home).base.id) return {};
    const name = (await this.host.kaji.bases()).find((b) => b.baseId === main)?.name;
    return { alone: name ? `${main} (${name})` : main };
  }

  /**
   * Restore through bounded event pages, keeping the original request and the latest clarification context: with its
   * secrets, which only the nervous process's memory has, or `secretGone` when they are lost (B-598-T02).
   */
  async clarificationHistory(sortieId: string) {
    const events: SortieEvent[] = [];
    let after = 0;
    for (;;) {
      const page = (await this.host.nervous.call('misato.said', { sortieId, after })) as SortieEvent[];
      if (!page.length) break;
      events.push(...page);
      after = page.at(-1)!.sequence;
    }
    const request = events.find((e) => e.kind === 'misato.request');
    const original = request?.kind === 'misato.request' ? request.payload.text : '';
    const about = request?.kind === 'misato.request' ? (request.payload.about ?? '') : '';
    const context: Turn[] = [];
    for (const e of events) {
      if (e.kind === 'misato.asked')
        context.push({ request: context.length ? context.at(-1)!.request : original, reply: e.payload.text });
      if (e.kind === 'misato.answered') context.push({ request: e.payload.text });
    }
    // The current answer is the request, not an earlier exchange. Always retain the original intent.
    context.pop();
    const earlier = context.slice(-2);
    if (earlier[0]?.request !== original) earlier.unshift({ request: original });
    const advice = events.find((e) => e.kind === 'misato.consult');
    const answer = events.filter((e) => e.kind === 'misato.answered').at(-1);
    return {
      answer: answer?.kind === 'misato.answered' ? answer.payload.text : undefined,
      secretGone: events.some((e) => e.kind.startsWith('misato.') && e.kind !== 'misato.reply' && hides(e.payload)),
      steps: events.flatMap((e) => (e.kind === 'misato.step' ? [e.payload.step] : [])),
      context: earlier.map((t) => ({
        request: (t.request === original ? withContext(original, about) : t.request).slice(0, 1000),
        ...(t.reply ? { reply: t.reply.slice(0, 1000) } : {}),
      })),
      advice: advice?.kind === 'misato.consult' ? advice.payload.advice : undefined,
      conversation: request?.kind === 'misato.request' ? request.payload.conversation : undefined,
      original,
      route: keptRoute(events),
      /** All the owner wrote here before the current answer, whole and without the page: `context` holds less. */
      said: [original, ...events.flatMap((e) => (e.kind === 'misato.answered' ? [e.payload.text] : [])).slice(0, -1)],
    };
  }

  note(sortieId: string, kind: ChatNoteKind, payload: object) {
    return this.host.nervous.call('misato.note', { sortieId, kind, payload });
  }

  /** Records a step, cutting an oversized result so the event stays within its bound. */
  async record(
    sortieId: string,
    steps: Step[],
    step: Step,
    actionId?: string,
    durationMs?: number,
    model?: string,
    tokens: StepTokens = {},
  ) {
    const fitted = JSON.stringify(step).length > 12000 ? { ...step, result: { truncated: true } } : step;
    steps.push(fitted);
    await this.note(sortieId, 'misato.step', {
      step: fitted,
      ...(actionId ? { actionId } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(model ? { model: model.slice(0, 200) } : {}),
      ...(durationMs !== undefined ? tokens : {}),
    });
  }
}
