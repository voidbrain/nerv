import { computed, effect, inject, Service, signal, untracked } from '@angular/core';
import { failureLine } from '../../src/comms-view.ts';
import { Language } from './language.ts';
import { MisatoChat } from './misato-chat.ts';
import { Session } from './session.ts';

/** What POST /api/voice/draft makes of the heard words (src/voice.ts). */
interface Draft {
  transcript: string;
  language: 'it' | 'en';
  refused: boolean;
  confirmationRequired?: boolean;
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
}

const recognition = () => {
  const w = window as unknown as Record<string, (new () => Recognition) | undefined>;
  return w['SpeechRecognition'] ?? w['webkitSpeechRecognition'];
};

/**
 * F-130-T34: speaking to NERV in the chat with Misato. The browser hears the words, POST /api/voice/draft reads them and
 * they wait for the owner's yes; the answer is a line of the conversation (misato-chat.ts). F-083-T08, B-605: a whole
 * command of this conversation's open cooking session runs with no yes. Read replies aloud speaks each answer given
 * while it is on, never while the microphone is open.
 */
@Service()
export class Voice {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  private readonly chat = inject(MisatoChat);
  /** Whether this browser can listen; without it there is no Speak. */
  readonly canListen = !!recognition();
  readonly listening = signal(false);
  private ear: Recognition | null = null;
  /** The heard words that wait for a yes, or a refused request. */
  readonly draft = signal<Draft | null>(null);
  /** The microphone did not hear: not allowed, or nothing understood. */
  readonly unheard = signal<'' | 'blocked' | 'nothing'>('');
  readonly aloud = signal(false);
  readonly speaking = signal(false);
  /** The last answer is in the chat, but its voice failed. */
  readonly unread = signal(false);
  /** The last answer knows a picture, and no voice of this computer can read it. */
  readonly keptQuiet = signal(false);
  /** How many answers were to be read: only the newest one's voice counts. */
  private answers = 0;
  private readonly locale = computed(() => (this.language.lang() === 'it' ? 'it-IT' : 'en-US'));
  private readonly voices = signal<readonly SpeechSynthesisVoice[]>(window.speechSynthesis?.getVoices() ?? []);
  /** A voice of this computer for the language: one of the browser's others may read the reply on its maker's servers. */
  private readonly ownVoice = computed(() => {
    const own = this.voices().filter((v) => v.localService && v.lang.slice(0, 2) === this.locale().slice(0, 2));
    return own.find((v) => v.lang.replace('_', '-') === this.locale()) ?? own[0];
  });
  /** Reading aloud may leave the computer: said once the browser has told its voices, or when the owner turns it on. */
  readonly voiceIsOnline = computed(
    () => !!window.speechSynthesis && !this.ownVoice() && (this.voices().length > 0 || this.aloud()),
  );

  constructor() {
    window.speechSynthesis?.addEventListener('voiceschanged', () =>
      this.voices.set(window.speechSynthesis.getVoices()),
    );
    effect(() => {
      const answer = this.chat.answered();
      if (answer) untracked(() => this.aloud() && void this.speak(answer.text, answer.picture));
    });
  }

  listen(): void {
    const Listener = recognition();
    if (!Listener || this.listening()) return;
    // B-605: the microphone must not hear NERV's own "ready, next step".
    this.stop();
    const ear = (this.ear = new Listener());
    ear.lang = this.locale();
    ear.interimResults = false;
    this.draft.set(null);
    this.unheard.set('');
    this.listening.set(true);
    let taken = false;
    ear.onresult = (ev) => {
      // One result a press: some browsers give the same one twice, and "next" would move two steps.
      if (this.ear !== ear || taken) return;
      taken = true;
      this.listening.set(false);
      void this.heard(ear, ev.results[0]?.[0]?.transcript.trim() ?? '');
    };
    ear.onerror = (ev) => {
      if (this.ear !== ear) return;
      this.listening.set(false);
      this.unheard.set(ev.error === 'not-allowed' || ev.error === 'service-not-allowed' ? 'blocked' : 'nothing');
    };
    ear.onend = () => {
      if (this.ear === ear) this.listening.set(false);
    };
    try {
      ear.start();
    } catch {
      this.deafen();
      this.unheard.set('nothing');
    }
  }

  /** Stops listening: what the microphone still hears is dropped. */
  deafen(): void {
    const ear = this.ear;
    this.ear = null;
    this.listening.set(false);
    ear?.abort();
  }

  /** The chat left the page: no microphone, no voice and no heard words stay behind. */
  leave(): void {
    this.deafen();
    this.setAloud(false);
    this.draft.set(null);
    this.unheard.set('');
  }

  /** Words whose microphone was let go meanwhile (the owner left, stopped it or speaks anew) are dropped. */
  private async heard(ear: Recognition, transcript: string): Promise<void> {
    if (!transcript) return this.unheard.set('nothing');
    try {
      const { draft } = (await this.session.request('voice/draft', {
        method: 'POST',
        body: JSON.stringify({ transcript, language: this.language.lang(), conversation: this.chat.here() }),
      })) as { draft: Draft };
      if (this.ear !== ear) return;
      this.draft.set(draft);
      if (draft.confirmationRequired === false) await this.confirm(false);
    } catch (e) {
      if (this.ear === ear) this.fail(e);
    }
  }

  /** `tapped`: the owner said yes. The draft goes at once, so a second tap finds none and the request acts once. */
  async confirm(tapped = true): Promise<void> {
    const draft = this.draft();
    if (!draft || draft.refused) return;
    this.draft.set(null);
    await this.chat.send(draft.transcript, '', async ({ conversation, requestId }) => {
      const answer = (await this.session.request('voice/confirm', {
        method: 'POST',
        body: JSON.stringify({
          transcript: draft.transcript,
          confirmed: tapped,
          language: draft.language,
          conversation,
          requestId,
        }),
      })) as { result?: unknown };
      return answer.result;
    });
  }

  setAloud(on: boolean): void {
    this.aloud.set(on);
    this.unread.set(false);
    this.keptQuiet.set(false);
    if (!on) this.stop();
  }

  stop(): void {
    window.speechSynthesis?.cancel();
    this.speaking.set(false);
  }

  /** `picture`: the text can hold what a picture said, so only a voice of this computer reads it. */
  private async speak(text: string, picture: boolean): Promise<void> {
    if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === 'undefined') return;
    const answer = ++this.answers;
    this.unread.set(false);
    const quiet = () => picture && !this.ownVoice();
    this.keptQuiet.set(quiet());
    if (quiet()) return;
    try {
      const { speech } = (await this.session.request('voice/speak', {
        method: 'POST',
        body: JSON.stringify({ text, language: this.language.lang() }),
      })) as { speech: { text: string; locale: string; rate: number } };
      // B-605-T02: a newer answer came meanwhile: this one would cut it off.
      if (answer !== this.answers || !speech.text || !this.aloud() || this.listening()) return;
      if (quiet()) return this.keptQuiet.set(true);
      window.speechSynthesis.cancel();
      const words = new SpeechSynthesisUtterance(speech.text);
      words.lang = speech.locale;
      words.rate = speech.rate;
      words.voice = this.ownVoice() ?? null;
      words.onend = () => this.speaking.set(false);
      words.onerror = (ev) => {
        this.speaking.set(false);
        // Stopped on purpose, by Stop or by the next answer.
        if (ev.error !== 'interrupted' && ev.error !== 'canceled') this.unread.set(true);
      };
      this.speaking.set(true);
      window.speechSynthesis.speak(words);
    } catch {
      if (answer === this.answers) this.unread.set(true);
    }
  }

  private fail(e: unknown): void {
    this.chat.say(failureLine(e instanceof Error ? e.message : String(e), this.language.lang()));
  }
}
