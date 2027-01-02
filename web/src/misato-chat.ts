import { computed, effect, inject, linkedSignal, Service, signal, untracked } from '@angular/core';
import {
  failureLine,
  freshLine,
  isCommand,
  newConversationId,
  notShownYet,
  pendingLine,
  replyLines,
  savedConversation,
  type CommsLine,
} from '../../src/comms-view.ts';
import { cancelledLine, queuedLine, type TraceLine } from '../../src/comms-trace.ts';
import { memoryLine, olderPage, type SaidIn } from '../../src/older-messages.ts';
import { Language } from './language.ts';
import { PictureDraft } from './picture-draft.ts';
import { RequestError, Session } from './session.ts';

/** B-175: the conversation is kept for this tab, under the same key as the old dashboard, so a reload stays in it. */
const CONVERSATION = 'nerv.dashboard.conversation';

/** F-250-T03: how often the page asks what Misato still sees, while she sees some of it. */
const RECALL_MS = 60_000;

/** A line said in this tab. */
export interface Said extends TraceLine {
  conversation: string;
  /** What the request is doing (planning, queued, cancelled): the Comms log says it, the floating chat has its own line. */
  progress?: boolean;
  /** Read back from the service: said before a reload, or older. */
  kept?: boolean;
  /** F-250-T03: where a line read back was said. */
  from?: SaidIn;
  /** A queued request's line offers Cancel until it is used. */
  cancel?: string;
  /** An answer's sortie (its full id): a page that shows its checklist finds it in that sortie's trace. */
  answers?: string;
  /** Its exchange's sortie, `''` when there is none; a question has none until its answer comes (B-563). */
  exchange?: string;
}

/** How a request goes out: typed text to POST /api/chat; spoken words say their own way (voice.ts). */
export type Ask = (request: { conversation: string; requestId: string }) => Promise<unknown>;

/**
 * F-250-T01: the one conversation with Misato, whatever the page: its id, its lines and what waits, for the floating
 * chat (workshop-chat.ts) and the Dashboard's Comms panel, two views of it. The page and what is selected there are its
 * About line.
 */
@Service()
export class MisatoChat {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly draft = inject(PictureDraft);
  private readonly lang = computed(() => this.language.lang());
  /** Whether the floating chat is open; it stays so from page to page. */
  readonly open = signal(false);
  /** The page's name, and what is selected on it (a step, a sortie, a job, a run row's agents) or ''. */
  readonly page = signal('');
  readonly item = signal('');
  /** The About line: "Workshop · Harness:F-119-T12"; cleared by its chip until the page or the item changes. */
  readonly about = linkedSignal(() => [this.page(), this.item()].filter(Boolean).join(' · '));
  /** What was said in this tab, in the order it was said. */
  readonly said = signal<readonly Said[]>([]);
  private readonly conversation = signal('');
  /** This tab's conversation, for what is asked about words not sent yet (voice.ts). */
  readonly here = this.conversation.asReadonly();
  private readonly waiting = signal<readonly string[]>([]);
  readonly pending = computed(() => this.waiting().includes(this.conversation()));
  /** The floating chat's lines: this conversation's, without the progress the chat shows on a line of its own. */
  readonly lines = computed(() => this.said().filter((l) => l.conversation === this.conversation() && !l.progress));
  /** This conversation's request that waits behind others, with its Cancel, while it waits. */
  readonly queued = computed(() =>
    this.pending()
      ? this.said()
          .filter((l) => l.conversation === this.conversation() && l.cancel)
          .at(-1)
      : undefined,
  );
  /** The last answer Misato or Maya gave in this tab, for Read replies aloud. */
  readonly answered = signal<{ text: string; picture: boolean } | null>(null);
  /** F-130-T49: the last request sent to Misato (no slash command): the full dashboard then shows its new sortie. */
  readonly sent = signal('');
  /** The last request that ended, with its sortie or ''. */
  readonly ended = signal({ request: '', sortie: '' });
  /** F-250-T03: the exchanges Misato still sees, or null while that is not known. */
  private readonly seen = signal<ReadonlySet<string> | null>(null);
  /** The page of older messages to read next: null when there is none, undefined for the newest. */
  private readonly cursor = signal<number | null | undefined>(undefined);
  private readonly reading = signal(false);
  /** Counts the pages asked for: only the last one asked shows. */
  private reads = 0;
  /** There are older messages to read back. */
  readonly more = computed(
    () => this.cursor() !== null && !this.unread() && !(this.cursor() === undefined && this.reading()),
  );
  /** The messages kept by the service could not be read: the chat says so and offers to try again. */
  readonly unread = signal(false);
  private seq = 0;
  /** Counts sign-ins and sign-outs: what was asked before one never shows after it. */
  private signIn = 0;

  constructor() {
    const kept = savedConversation(this.kept());
    if (kept) this.conversation.set(kept);
    else this.start();
    // Signing out clears what was said here, and a reply still on its way is dropped; signing in again reads back what
    // Misato still sees, as a reload does.
    effect(() => {
      const signedIn = !!this.session.token();
      untracked(() => {
        this.signIn++;
        this.said.set([]);
        this.waiting.set([]);
        this.newest();
        if (signedIn) void this.older();
      });
    });
    setInterval(() => {
      if (this.seen()?.size && !document.hidden) void this.recall();
    }, RECALL_MS);
  }

  /** Opens the chat about something other than the page's selection. */
  ask(about: string): void {
    this.item.set(about);
    this.about.set([this.page(), about].filter(Boolean).join(' · '));
    this.open.set(true);
  }

  /**
   * Sends to Misato (or a slash command to Maya); the reply's sortie, when there is one. `withPicture`: the owner sent it
   * from a chat that shows the chosen picture, which then goes too.
   */
  async send(text: string, about = '', ask?: Ask, withPicture = false): Promise<string> {
    const message = text.trim();
    if (!message) return '';
    const lang = this.lang();
    this.keep();
    const conversation = this.conversation();
    const signIn = this.signIn;
    const add = (progress: boolean, ...lines: (CommsLine & Pick<Said, 'cancel' | 'answers' | 'exchange'>)[]) =>
      signIn === this.signIn && this.add(conversation, lines, progress);
    // F-142-T05: the picture goes first, and the message then names it.
    const picture = withPicture ? this.draft.send() : undefined;
    picture?.catch(() => {});
    const asked = `tab:${this.seq}`;
    add(false, { who: 'you', text: message, tone: 'none' });
    add(true, pendingLine(message, lang));
    this.waiting.update((w) => [...w, conversation]);
    const requestId = crypto.randomUUID();
    if (!isCommand(message)) this.sent.set(requestId);
    let settled = false;
    // As live.js: a request still unanswered shortly after it went says how many requests wait ahead of it.
    const queueTimer = isCommand(message)
      ? null
      : setTimeout(async () => {
          const queued = await this.session
            .request('queue')
            .then((q) => queuedLine(q, requestId, lang))
            .catch(() => null);
          if (queued && !settled) add(true, { who: 'misato', text: queued, tone: 'warn', cancel: requestId });
        }, 60);
    try {
      const id = await picture;
      const reply = ask
        ? await ask({ conversation, requestId })
        : await this.session.request('chat', {
            method: 'POST',
            body: JSON.stringify({
              message,
              conversation,
              requestId,
              ...(about ? { about: about.slice(0, 300) } : {}),
              ...(id ? { picture: id } : {}),
            }),
          });
      const sortie = (reply as { sortieId?: unknown } | null)?.sortieId;
      const sortieId = typeof sortie === 'string' ? sortie : '';
      this.ended.set({ request: requestId, sortie: sortieId });
      const lines = replyLines(reply, lang);
      add(false, ...lines.map((l) => ({ ...l, answers: sortieId, exchange: sortieId })));
      if (signIn === this.signIn) this.settle(asked, sortieId, conversation);
      if (signIn === this.signIn && conversation === this.conversation() && sortieId) {
        this.seen.update((s) => new Set(s).add(sortieId));
        void this.recall();
      }
      if (signIn === this.signIn && lines.length) {
        const picture = (reply as { picture?: unknown }).picture === true;
        this.answered.set({ text: lines[0]!.text, picture });
      }
      return sortieId;
    } catch (e) {
      this.ended.set({ request: requestId, sortie: '' });
      add(false, failureLine(e instanceof RequestError ? e.message : String(e), lang));
      if (signIn === this.signIn) this.settle(asked, '', conversation);
      return '';
    } finally {
      settled = true;
      if (queueTimer) clearTimeout(queueTimer);
      if (signIn === this.signIn) this.waiting.update((w) => w.filter((_, i) => i !== w.indexOf(conversation)));
    }
  }

  /** Cancel on a queued request's line: DELETE /api/queue/<id>, and the trace says how it went. */
  async cancel(line: Said): Promise<void> {
    const id = line.cancel;
    if (!id) return;
    this.said.update((all) => all.map((l) => (l.cancel === id ? { ...l, cancel: undefined } : l)));
    let problem: string | undefined;
    try {
      await this.session.request('queue/' + encodeURIComponent(id), { method: 'DELETE' });
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    this.add(line.conversation, [{ who: 'misato', ...cancelledLine(this.lang(), problem) }], true);
  }

  /** New conversation: Misato no longer sees the earlier messages, and the floating chat starts with Maya saying so. */
  fresh(): void {
    this.newest();
    this.start();
    this.keep();
    this.say(freshLine(this.lang()));
  }

  /** A line of NERV's own in this conversation. */
  say(line: CommsLine): void {
    this.add(this.conversation(), [line]);
  }

  /** The question's exchange is known: what was read of it before its answer came is not shown a second time. */
  private settle(asked: string, exchange: string, conversation: string): void {
    this.said.update((all) => {
      const lines = all.map((l) => (l.key === asked ? { ...l, exchange } : l));
      const read = lines.filter((l) => l.kept);
      const left = new Set(
        notShownYet(
          read,
          lines.filter((l) => !l.kept && l.exchange && l.conversation === conversation),
        ),
      );
      return lines.filter((l) => !l.kept || left.has(l));
    });
  }

  private add(
    conversation: string,
    lines: readonly (CommsLine & Pick<Said, 'cancel' | 'answers' | 'exchange'>)[],
    progress = false,
  ): void {
    const at = Date.now();
    this.said.update((shown) => [
      ...shown,
      ...lines.map((l) => ({ ...l, at, key: `tab:${this.seq++}`, sortie: '', chat: true, conversation, progress })),
    ]);
  }

  /** F-250-T03: the line that says where Misato's memory begins among these, to be put before the line at `at`. */
  memory(lines: readonly { exchange?: string }[]) {
    return memoryLine(lines, this.seen(), this.lang());
  }

  private newest(): void {
    this.unread.set(false);
    this.seen.set(null);
    this.cursor.set(undefined);
    // A page still on its way belongs to what was here before: it neither shows nor keeps the next one waiting.
    this.reads++;
    this.reading.set(false);
  }

  /**
   * F-250-T03: a page of older messages from the service, whatever their conversation; after a reload or a sign-in the
   * newest. The browser keeps none.
   */
  async older(): Promise<void> {
    const conversation = this.conversation();
    const before = this.cursor();
    if (before === null || this.reading()) return;
    const read = ++this.reads;
    this.unread.set(false);
    this.reading.set(true);
    const here = () => read === this.reads;
    try {
      const page = olderPage(
        await this.session.request(
          `chat/history?conversation=${encodeURIComponent(conversation)}${before ? `&before=${before}` : ''}`,
        ),
        this.lang(),
      );
      if (!here()) return;
      const lines = page.lines.map((l) => ({ ...l, kept: true, conversation }));
      const keys = new Set(lines.map((l) => l.key));
      this.said.update((all) => {
        // Read before New conversation too: one line for each message.
        const shown = all.filter((l) => !keys.has(l.key));
        return [
          ...notShownYet(
            lines,
            shown.filter((l) => l.conversation === conversation),
          ),
          ...shown,
        ];
      });
      this.cursor.set(page.next);
      // What was answered while this was read is seen too.
      if (page.remembers) this.seen.update((s) => new Set([...(s ?? []), ...page.remembers!]));
    } catch {
      if (here()) this.unread.set(true);
    } finally {
      if (here()) this.reading.set(false);
    }
  }

  /** What Misato still sees of this conversation, asked again: it goes with time. */
  private async recall(): Promise<void> {
    const conversation = this.conversation();
    const signIn = this.signIn;
    try {
      const { exchanges } = (await this.session.request('chat?conversation=' + encodeURIComponent(conversation))) as {
        exchanges: { sortieId?: string }[];
      };
      if (signIn === this.signIn && conversation === this.conversation())
        this.seen.set(new Set(exchanges.flatMap((e) => e.sortieId ?? [])));
    } catch {
      // asked again in a minute
    }
  }

  private start(): void {
    this.conversation.set(newConversationId(crypto.getRandomValues(new Uint8Array(8))));
  }

  /** Kept for a reload once something is said: a tab that never wrote to Misato stores nothing. */
  private keep(): void {
    try {
      sessionStorage.setItem(CONVERSATION, this.conversation());
    } catch {
      // a private window keeps it until the reload
    }
  }

  private kept(): string | null {
    try {
      return sessionStorage.getItem(CONVERSATION);
    } catch {
      return null;
    }
  }
}
