import { pushAvailable, pushSubscribed, setPush } from './push-subscription.ts';
import { Component, CUSTOM_ELEMENTS_SCHEMA, computed, effect, inject, signal, untracked } from '@angular/core';
import { NgOptimizedImage } from '@angular/common';
import { messages } from './i18n';
import { RouterLink } from '@angular/router';
import { UpdatePrompt } from './update-prompt';
import { DoctorView } from './doctor-view';
import { BxSurface, type SurfaceLabels } from '@voidbrain/bricks/surfaces';
import { BatteryCards, type BatteryCardItem } from './battery-cards';
import { RemindersPanel } from './reminders-panel';
import { InboxPanel } from './inbox-panel';
import { Modules } from './modules-panel';
import { BaseSwitcher } from './base-switcher.ts';
import { Language } from './language.ts';
import { LanguageControl } from './language-control.ts';
import { Session, SW_BYPASS, type SignInFailure } from './session.ts';
import { withLoadablePhotos } from './surface-photos.ts';
/**
 * The simple workspace page (the owner's "Nodo", route `/`): sign-in, status card, reminders and inbox, doctor view,
 * push toggle and push to talk. F-130-T15 maps each part to the step that reuses, keeps or retires it; F-130-T16 makes
 * it the simple layout beside the full dashboard (route `/full`). Sign-in is the shared Session (F-130-T01).
 */
@Component({
  selector: 'nerv-nodo',
  imports: [
    NgOptimizedImage,
    RouterLink,
    UpdatePrompt,
    DoctorView,
    BxSurface,
    BatteryCards,
    RemindersPanel,
    InboxPanel,
    LanguageControl,
    BaseSwitcher,
  ],
  schemas: [CUSTOM_ELEMENTS_SCHEMA],
  template: `
<div class="shell"><aside><a class="brand" href="/"><img ngSrc="brand.svg" priority width="48" height="36" alt="NERV Agency">NERV<span>{{t().agent}}</span></a><nav [attr.aria-label]="t().workspace"><button (click)="view.set('home')" [class.active]="view()==='home'">◈ &nbsp; {{t().overview}}</button><button (click)="view.set('reminders')" [class.active]="view()==='reminders'">◷ &nbsp; {{t().reminders}}</button><button (click)="view.set('doctor')" [class.active]="view()==='doctor'">+ &nbsp; {{t().doctor}}</button></nav><div class="sidebar-foot"><i></i> Nodo · v0.1<br><small>{{t().foot}}</small></div></aside>
<main><nerv-update-prompt [t]="t()" /><header><nerv-language-control />@defer (on immediate) {<nerv-base-switcher />}<span>{{t().workspace}}</span><button class="quiet refresh-btn" (click)="refresh()">{{t().refresh}}</button>@if(connected()&&pushSupported()){<button class="quiet push-toggle" [class.active]="pushSubscribed()" [attr.aria-pressed]="pushSubscribed()" [disabled]="pushPending()" (click)="togglePush()">{{pushSubscribed()?t().pushActive:t().pushInactive}}</button>}<a class="full-link" routerLink="/full">{{t().fullDashboard}} →</a></header><section class="intro"><p class="eyebrow">{{t().tagline}}</p><h1>{{t().world}}<br><em>{{t().together}}</em></h1><p>{{t().intro}}</p></section>
@if(!connected()){<section class="connect panel"><h2>{{t().connectTitle}}</h2><p>{{t().connectHint}}</p><form (submit)="$event.preventDefault();signIn(token.value);token.value=''"><label>{{t().token}}<input #token name="signin" type="password" autocomplete="off" placeholder="XXXX-XXXX"></label><button type="submit">{{t().connect}}</button></form></section>}
@if(error()){<p role="alert" class="error">{{error()}}</p>}
@if(connected()){<h2 class="sr-only">{{t().surfaceStatus}}</h2>@defer (on immediate) {<bx-surface [surface]="statusSurface()" [labels]="surfaceLabels()" [rejectedText]="t().surfaceRejected" (rejected)="onSurfaceRejected($event)" (checklistToggle)="onChecklistToggle($event)"></bx-surface>}
@if(view()!=='doctor'){<nerv-reminders [t]="t()" [language]="language()" [heading]="view()==='home'?t().horizon:t().reminders" [reload]="reload()" [busy]="paging()" (failed)="error.set($event)" /><nerv-inbox [t]="t()" [language]="language()" [reload]="reload()" [busy]="paging()" (failed)="error.set($event)" />}
@if(view()==='doctor'){<nerv-doctor-view [t]="t()" [raw]="doctorRaw()"></nerv-doctor-view>}
@if(modules.shown('fpvbuddy')){<nerv-battery-cards [cards]="batteries()" [t]="t()" [language]="language()" (addBattery)="onAddBattery($event)" />}
<section class="panel ptt" aria-label="Push to talk"><h3>{{t().pttTitle}}</h3><div class="ptt-controls"><button type="button" class="quiet ptt-btn" (click)="startPushToTalk()">{{pttListening()?t().pttListening:t().pttHold}}</button><input type="text" class="ptt-input" [value]="pttTranscript()" (input)="pttTranscript.set($any($event.target).value)" [placeholder]="t().pttPlaceholder" maxlength="4000"><button type="button" class="quiet" (click)="preparePttDraft()" [disabled]="!pttTranscript().trim()">{{t().pttReview}}</button><label class="tts-toggle"><input type="checkbox" [checked]="spokenReplies()" (change)="toggleSpokenReplies()"> {{t().ttsToggle}}</label>@if(ttsSpeaking()){<button type="button" class="quiet" (click)="stopSpeaking()">{{t().ttsStop}}</button>}</div>@if(pttDraft(); as d){<div class="ptt-confirm" role="region" aria-live="polite"><p><strong>{{d.intent}}</strong> ({{d.language}}) — {{d.reason}}</p><div class="ptt-actions"><button type="button" class="ptt-confirm-btn" [disabled]="d.refused" (click)="confirmPttDraft()">{{t().pttConfirm}}</button><button type="button" class="quiet" (click)="cancelPttDraft()">{{t().pttCancel}}</button></div></div>}</section>
<section class="roadmap"><span class="eyebrow">{{t().network}}</span><h2>{{t().room}}</h2><div class="cards"><article><span>01 / MAC</span><h3>{{t().models}}</h3><p>{{t().modelsHint}}</p><small>{{t().planned}}</small></article><article><span>02 / MINI PC</span><h3>{{t().home}}</h3><p>{{t().homeHint}}</p><small>{{t().planned}}</small></article><article><span>03 / RASPBERRY PI</span><h3>{{t().devices}}</h3><p>{{t().devicesHint}}</p><small>{{t().planned}}</small></article></div></section>}
<footer>NERV Agency <span>{{t().control}}</span></footer></main></div>`,
})
export class Nodo {
  private readonly session = inject(Session);
  /** F-159: the FPV battery cards belong to the FPVBuddy module and hide while it is off. */
  protected readonly modules = inject(Modules);
  customSurface = signal<unknown>(null);
  statusSurface = computed(
    () =>
      this.customSurface() ?? {
        version: 1,
        component: 'nerv-status-card',
        props: { title: this.t().doctor, detail: this.t().doctorHint, status: this.runtimeState() },
      },
  );
  /** The status card reads "Stato: ok" / "Status: ok" (owner 2026-11-27: a bare "ok" said nothing). */
  surfaceLabels = computed<SurfaceLabels>(() => ({ status: { status: this.t().surfaceStatus } }));
  /** B-468: a recipe card's photos load through the bearer token before the card is shown (an `<img>` sends none). */
  async showSurface(s: unknown) {
    this.customSurface.set(await withLoadablePhotos(s, (url) => this.session.blobUrl(url)));
  }
  /** Kept for the browser test: a rejected payload and the reason, newest last. */
  onSurfaceRejected(reason: string) {
    const w = window as unknown as { __nervSurfaceRejections?: { reason: string; raw: unknown }[] };
    (w.__nervSurfaceRejections ??= []).push({ reason, raw: this.customSurface() });
  }
  runtimeState = signal<'ok' | 'waiting' | 'error'>('waiting');
  private readonly lang = inject(Language);
  language = this.lang.lang;
  t = computed(() => messages[this.language()]);
  changeLanguage(value: string) {
    this.lang.set(value);
  }

  paging = signal(false);
  private revision = 0;
  /** F-130-T17: counts refreshes; the reminders and inbox components re-read when it changes. */
  readonly reload = signal(0);
  view = signal('home');
  connected = signal(false);
  pushSupported = signal(false);
  pushSubscribed = signal(false);
  pushPending = signal(false);
  error = signal('');
  batteries = signal<BatteryCardItem[]>([]);
  doctor = signal('');
  doctorRaw = signal<unknown>({});
  pttListening = signal(false);
  pttTranscript = signal('');
  pttDraft = signal<{
    transcript: string;
    language: string;
    intent: string;
    refused: boolean;
    reason: string;
    confirmationRequired?: boolean;
  } | null>(null);
  spokenReplies = signal(false);
  ttsSpeaking = signal(false);
  startPushToTalk() {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
      };
    };
    const Rec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Rec) {
      void this.preparePttDraft();
      return;
    }
    const rec = new Rec();
    rec.lang = this.language() === 'it' ? 'it-IT' : 'en-US';
    rec.interimResults = false;
    this.pttListening.set(true);
    rec.onresult = (ev) => {
      const text = ev.results?.[0]?.[0]?.transcript ?? '';
      this.pttTranscript.set(text);
      void this.preparePttDraft(true);
    };
    rec.onerror = () => this.pttListening.set(false);
    rec.onend = () => this.pttListening.set(false);
    rec.start();
  }
  /** `heard`: the transcript came from speech recognition, not typed. */
  async preparePttDraft(heard = false) {
    const transcript = this.pttTranscript().trim();
    if (!transcript) return;
    const res = (await this.request('voice/draft', {
      method: 'POST',
      body: JSON.stringify({ transcript, language: this.language() }),
    })) as {
      draft?: {
        transcript: string;
        language: string;
        intent: string;
        refused: boolean;
        reason: string;
        confirmationRequired?: boolean;
      };
    };
    if (!res?.draft) return;
    this.pttRequest = crypto.randomUUID();
    this.pttDraft.set(res.draft);
    // F-083-T08: a spoken cooking-session command runs hands-free, with no confirmation tap.
    if (heard && res.draft.confirmationRequired === false && !res.draft.refused) await this.confirmPttDraft(false);
  }
  /** Names the draft's request: a second tap on Confirm is the same request, so it acts once. */
  private pttRequest = '';
  async confirmPttDraft(tapped = true) {
    const d = this.pttDraft();
    if (!d || d.refused) return;
    const res = (await this.request('voice/confirm', {
      method: 'POST',
      body: JSON.stringify({
        transcript: d.transcript,
        confirmed: tapped,
        language: d.language,
        requestId: this.pttRequest,
      }),
    })) as { result?: { reply?: string; text?: string } };
    this.pttDraft.set(null);
    this.pttTranscript.set('');
    const replyText = res?.result?.reply ?? res?.result?.text ?? d.reason;
    if (this.spokenReplies() && replyText) {
      await this.speakReply(replyText, d.language);
    }
  }
  cancelPttDraft() {
    this.pttDraft.set(null);
  }
  toggleSpokenReplies() {
    const next = !this.spokenReplies();
    this.spokenReplies.set(next);
    if (!next) this.stopSpeaking();
  }
  stopSpeaking() {
    const synth = (window as unknown as { speechSynthesis?: { cancel?: () => void } }).speechSynthesis;
    synth?.cancel?.();
    this.ttsSpeaking.set(false);
  }
  async speakReply(text: string, language?: string) {
    const synth = (
      window as unknown as {
        speechSynthesis?: { cancel: () => void; speak: (u: SpeechSynthesisUtterance) => void };
      }
    ).speechSynthesis;
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return;
    const res = (await this.request('voice/speak', {
      method: 'POST',
      body: JSON.stringify({ text, ...(language ? { language } : {}) }),
    })) as { speech?: { text: string; locale: string; rate: number } };
    if (!res?.speech?.text) return;
    synth.cancel();
    const utt = new SpeechSynthesisUtterance(res.speech.text);
    utt.lang = res.speech.locale;
    utt.rate = res.speech.rate;
    this.ttsSpeaking.set(true);
    utt.onend = () => this.ttsSpeaking.set(false);
    utt.onerror = () => this.ttsSpeaking.set(false);
    synth.speak(utt);
  }
  request(path: string, init: RequestInit = {}) {
    return this.session.request(path, init);
  }
  async connect() {
    await this.refresh();
    await this.checkPushSubscription();
  }
  /** The sign-in box: a short code pairs this device (installed app only); anything else is the admin token. */
  async signIn(value: string) {
    this.error.set('');
    const before = this.session.token();
    const failure = await this.session.signIn(value);
    if (failure) this.error.set(this.failureText(failure));
    // The same token again changes no signal, so the effect does not run: read now.
    else if (before && this.session.token() === before) await this.connect();
  }
  private failureText(failure: SignInFailure): string {
    const t = this.t();
    return {
      'installed-only': t.pairInstalledOnly,
      limit: t.pairLimit,
      full: t.pairFull,
      offline: t.connectionError,
      pair: t.pairError,
      code: t.codeError,
    }[failure];
  }
  private listChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('nerv-lists') : null;
  /** The shown surface when it is the checklist card of `listId`. */
  private shownList(listId: string) {
    const cur = this.customSurface() as {
      version?: number;
      component?: string;
      props?: { listId?: string; name?: string; items?: { id: string; text: string; done: boolean }[] };
    } | null;
    return cur?.component === 'nerv-checklist-card' && cur.props?.listId === listId ? cur : null;
  }
  private applyChecklistToggle(listId: string, itemId: string, done: boolean) {
    const cur = this.shownList(listId);
    if (cur?.props && Array.isArray(cur.props.items)) {
      this.customSurface.set({
        ...cur,
        props: {
          ...cur.props,
          items: cur.props.items.map((it) => (it.id === itemId ? { ...it, done } : it)),
        },
      });
    }
  }
  async onAddBattery(payload: {
    packNumber: number;
    series?: string;
    batteryType: string;
    cellCount: number;
    capacityMah: number;
    brand: string;
  }) {
    try {
      const r = (await this.request('batteries', { method: 'POST', body: JSON.stringify(payload) })) as {
        items?: BatteryCardItem[];
      };
      if (Array.isArray(r.items)) this.batteries.set(r.items);
    } catch (e) {
      this.error.set(e instanceof Error ? e.message : 'Failed to add battery.');
    }
  }
  async onChecklistToggle(ev: { listId: string; itemId: string; done: boolean }) {
    this.applyChecklistToggle(ev.listId, ev.itemId, ev.done);
    this.listChannel?.postMessage(ev);
    if (!this.session.token()) return;
    try {
      const r = await fetch('/api/lists/toggle', {
        method: 'POST',
        headers: { ...SW_BYPASS, Authorization: `Bearer ${this.session.token()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ itemId: ev.itemId, done: ev.done }),
      });
      if (r.ok) {
        const data = (await r.json()) as { surface?: unknown };
        // B-477: a surface shown while the answer travelled stays; the answer only refreshes the list it ticked.
        if (data.surface && this.shownList(ev.listId)) this.customSurface.set(data.surface);
      }
    } catch {
      // keep optimistic UI state when offline
    }
  }
  /** `npm start -- open` lands here with #code=…: drop it from the address and history first, then swap it once for the token. */
  constructor() {
    if (this.listChannel) {
      this.listChannel.onmessage = (msg: MessageEvent<{ listId?: string; itemId?: string; done?: boolean }>) => {
        const d = msg.data;
        if (d?.listId && d?.itemId && typeof d.done === 'boolean') {
          this.applyChecklistToggle(d.listId, d.itemId, d.done);
        }
      };
    }
    if (typeof window !== 'undefined') {
      (window as unknown as { __nervSetSurface?: (s: unknown) => void }).__nervSetSurface = (s: unknown) =>
        void this.showSurface(s);
      (window as unknown as { __nervApp?: Nodo }).__nervApp = this;
      (window as unknown as { __nervTogglePush?: () => Promise<void> }).__nervTogglePush = () => this.togglePush();
      if (pushAvailable()) this.pushSupported.set(true);
    }
    // F-130-T01: the shared Session signs in (login code, kept session or device, sign-in box); read when it does.
    effect(() => {
      const token = this.session.token();
      const failure = this.session.startFailure();
      untracked(() => {
        if (failure) this.error.set(this.failureText(failure));
        if (token) void this.connect();
        else this.connected.set(false);
      });
    });
  }
  async checkPushSubscription() {
    if (this.pushSupported()) this.pushSubscribed.set(await pushSubscribed());
  }
  async togglePush() {
    if (!this.pushSupported() || this.pushPending()) return;
    this.pushPending.set(true);
    this.error.set('');
    try {
      const on = !this.pushSubscribed();
      await setPush(on, (path, init) => this.request(path, init));
      this.pushSubscribed.set(on);
    } catch {
      this.error.set(this.t().pushError);
    } finally {
      this.pushPending.set(false);
    }
  }
  async refresh() {
    const revision = ++this.revision;
    // F-159: read beside the rest, never holding it up (a hub that does not answer would).
    void this.modules.load();
    this.error.set('');
    this.paging.set(true);
    // F-130-T17: the reminders and inbox components re-read their first pages.
    this.reload.update((n) => n + 1);
    try {
      const [d, b] = await Promise.all([
        this.request('doctor'),
        this.request('batteries').catch(() => ({ items: [] })),
      ]);
      if (revision !== this.revision) return;
      this.batteries.set((b as { items?: BatteryCardItem[] }).items ?? []);
      this.doctor.set(JSON.stringify(d, null, 2));
      this.doctorRaw.set(d);
      this.runtimeState.set(
        (d as { processes?: { brainAlive?: boolean } }).processes?.brainAlive === false ? 'waiting' : 'ok',
      );
      if (!this.connected()) {
        const language = (d as { language?: string }).language;
        if (language) this.changeLanguage(language);
      }
      this.connected.set(true);
    } catch (e) {
      if (revision === this.revision && this.session.paired() && (e as { status?: number }).status === 401) {
        // The pairing ended (revoked, 90 days unused or a rotated admin token): forget it and show the sign-in box.
        this.session.end();
        this.connected.set(false);
        this.error.set(this.t().deviceEnded);
      } else if (revision === this.revision) {
        this.runtimeState.set('error');
        this.error.set(this.t().connectionError);
      }
    } finally {
      if (revision === this.revision) this.paging.set(false);
    }
  }
}
