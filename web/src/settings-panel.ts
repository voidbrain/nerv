import { Component, computed, DestroyRef, inject, signal } from '@angular/core';
import { BxButton, BxCard, BxDisclosure, BxToggle } from '@voidbrain/bricks/components';
import {
  deviceLine,
  pairingRefusal,
  pairingView,
  commonWrite,
  settingSources,
  settingsModel,
  settingsProblem,
  settingsRebase,
  settingsToSend,
  settingsWrites,
  SETTINGS_WORDS,
  type SettingsDraft,
} from '../../src/settings-view.ts';
import { BrowserSignIns } from './browser-sign-ins.ts';
import { SYNC_THRESHOLD } from '../../src/needs-view.ts';
import { Language } from './language.ts';
import { RequestError, Session } from './session.ts';
import { WorkshopViewsStore } from './workshop-views.ts';

interface Device {
  id: string;
  name: string;
  created: number;
  lastUse: number;
  expires: number;
  current?: boolean;
}
/** A status line: a message key (its words follow the language) and/or the service's own text. */
type Note = {
  tone: 'ok' | 'danger' | 'muted';
  key?: 'stSaved' | 'stReloaded' | 'stNotReloaded' | 'stRevoked';
  text?: string;
} | null;

const CHECK = { key: 'checkHour', label: 'stCheckAt' } as const;
const APPLY = { key: 'applyHour', label: 'stApplyAt' } as const;
const QUIET_FROM = { key: 'quietFrom', label: 'stQuietFrom' } as const;
const QUIET_UNTIL = { key: 'quietUntil', label: 'stQuietUntil' } as const;
/** A row each. */
const HOURS = [[CHECK], [APPLY], [QUIET_FROM, QUIET_UNTIL]];
/** How long the form waits for an answer. */
const ANSWER_MS = 20_000;

/**
 * F-130-T03: the Settings section on /full, moved from the old dashboard: the update schedule and daily brief (GET and
 * POST /api/update/policy, GET and PUT /api/settings/schedule), Reload models (POST /api/models/reload), the paired
 * devices with Revoke (GET /api/devices, DELETE /api/devices/:id) and Pair a device (POST /api/device/codes, its QR).
 * Values and words come from src/settings-view.ts, shared with its tests.
 */
@Component({
  selector: 'nerv-settings-panel',
  imports: [BrowserSignIns, BxButton, BxDisclosure, BxToggle, BxCard],
  template: `
    <bx-card class="nerv-panel" flow [heading]="t().stTitle" headingId="dash-settings" id="settings">
      <div class="cols">
        <form #form class="block" data-testid="st-form" (submit)="$event.preventDefault(); save(form)" (input)="edit(form)" (change)="edit(form)">
          <div class="grid">
            <span id="st-updates">{{ t().stUpdates }}</span>
            <label><input type="checkbox" data-field="enabled" aria-labelledby="st-updates st-automatic" [checked]="draft().enabled" [disabled]="off()" /> <span id="st-automatic">{{ t().stAutomatic }}</span></label>
            <span></span>
            <select data-field="mode" [attr.aria-label]="t().stMode" [disabled]="off()">
              <option value="apply" [selected]="draft().mode === 'apply'">{{ t().stApply }}</option>
              <option value="notify" [selected]="draft().mode === 'notify'">{{ t().stNotify }}</option>
            </select>
            @for (row of HOURS; track row[0].key) {
              <span [class.pair]="row.length > 1">{{ row.length > 1 ? t().stQuiet : t()[row[0].label] }}</span>
              <span class="hour" [class.pair]="row.length > 1">
                @for (f of row; track f.key) {
                <input
                  type="number"
                  min="0"
                  max="23"
                  step="1"
                  [attr.data-field]="f.key"
                  [attr.aria-label]="t()[f.label]"
                  [value]="draft()[f.key]"
                  [disabled]="off()"
                />:00{{ $last ? '' : ' –' }}
                }
              </span>
            }
            <span class="pair">{{ t().stBrief }}</span>
            <span class="hour pair">
              <input type="checkbox" data-field="briefEnabled" [attr.aria-label]="t().stBrief" [checked]="draft().briefEnabled" [disabled]="off()" />
              <input
                type="time"
                data-field="briefAt"
                [attr.aria-label]="t().stBriefAt"
                [value]="draft().briefAt"
                [disabled]="off() || !draft().briefEnabled"
              />
            </span>
            <span class="wide">{{ t().stTimeZone }}</span>
            <input type="text" class="wide" spellcheck="false" autocomplete="off" data-field="timeZone" [attr.aria-label]="w().zone" [value]="draft().timeZone" [disabled]="off()" />
            <span class="wide">{{ w().fresh }}</span>
            <span class="hour wide">
              <input type="number" min="30" max="3600" step="1" data-field="channelFreshSeconds" [attr.aria-label]="w().freshWhat" [value]="draft().channelFreshSeconds" [disabled]="off()" />s
            </span>
          </div>
          <p class="meta" data-testid="st-sync">{{ w().sync(SYNC_THRESHOLD) }}</p>
          @if (sources().length) {
            <div class="meta actions" data-testid="st-sources">
              @for (s of sources(); track s.key) {
                <span class="actions" [attr.data-source]="s.key">
                  {{ s.text }}
                  @if (s.overridden) {
                    <bx-button class="nerv-act" type="button" size="sm" [attr.data-clear-override]="s.key" [disabled]="off()" [ariaLabel]="t().stUseCommon + ': ' + s.label" (pressed)="clearOverride(s)">{{ t().stUseCommon }}</bx-button>
                  }
                </span>
              }
            </div>
          }
          @if (isMain()) {
            <label><input type="checkbox" data-testid="st-every-base" [checked]="everyBase()" [disabled]="off()" (change)="everyBase.set($any($event.target).checked)" /> {{ t().stEveryBase }}</label>
          }
          <p class="actions">
            <button type="submit" class="open" data-testid="st-save" [disabled]="off()">
              {{ busy() ? t().stApplying : t().stSave }}
            </button>
            @if (unread() === 'failed') {
              <button type="button" class="open" data-testid="st-read" (click)="load()">{{ t().stRefresh }}</button>
            }
            <span role="status" data-testid="st-status" [class]="unread() === 'failed' ? 'danger' : (saveNote()?.tone ?? 'muted')">{{
              unread() ? (unread() === 'failed' ? w().unread : t().stLoading) : saveNote() ? say(saveNote()) : dirty() ? t().stUnsaved : ''
            }}</span>
          </p>
        </form>
        <section class="block" data-testid="st-devices" [attr.aria-label]="t().stDevices">
          <p class="head">
            <strong>{{ t().stDevices }}</strong>
            <span class="actions">
              <button type="button" class="open" data-testid="st-pair" (click)="pair()">{{ t().stPair }}</button>
              <button type="button" class="open" (click)="loadDevices()">{{ t().stRefresh }}</button>
            </span>
          </p>
          @if (pairing(); as p) {
            <div data-testid="st-pairing" role="status">
              @if (p.kind === 'code') {
                @if (p.qr; as q) {
                  <svg class="qr" [attr.viewBox]="'0 0 ' + q.size + ' ' + q.size" role="img" [attr.aria-label]="t().stQr" shape-rendering="crispEdges">
                    <rect [attr.width]="q.size" [attr.height]="q.size" />
                    <path [attr.d]="q.d" />
                  </svg>
                } @else {
                  <p class="meta">{{ p.qrNote }}</p>
                }
                <p>
                  {{ t().stCode }} <strong class="code" data-testid="st-code">{{ p.code }}</strong>
                  <span class="meta">{{ t().stCodeUntil }} {{ p.until }}</span>
                </p>
                <p class="meta">{{ t().stScan }}</p>
                @if (p.hint; as h) {
                  <p [class]="h.tone">{{ h.text }}</p>
                }
              } @else {
                <p [class]="p.kind === 'error' ? 'danger' : 'muted'">{{ p.text }}</p>
              }
            </div>
          }
          @if (devices() === null) {
            <p class="meta">{{ t().stLoading }}</p>
          } @else {
            <ul class="devices">
              @for (d of devices(); track d.id) {
                <li [attr.data-device]="d.id">
                  <span>
                    <strong>{{ d.name }}</strong>
                    @if (d.current) {
                      <span class="ok"> · {{ t().stThisDevice }}</span>
                    }
                    <br /><span class="meta">{{ line(d) }}</span>
                  </span>
                  @if (confirming() === d.id) {
                    <span class="actions">
                      <button type="button" class="open danger" data-testid="st-revoke-yes" (click)="revoke(d)">{{ t().stRevoke }}</button>
                      <button type="button" class="open" (click)="confirming.set('')">{{ t().stCancel }}</button>
                    </span>
                  } @else {
                    <button
                      type="button"
                      class="open danger"
                      data-testid="st-revoke"
                      [attr.aria-label]="t().stRevoke + ' ' + d.name + (d.current ? ' (' + t().stThisDevice + ')' : '')"
                      (click)="confirming.set(d.id)"
                    >
                      {{ t().stRevoke }}
                    </button>
                  }
                </li>
              } @empty {
                <li class="meta">{{ t().stNoDevices }}</li>
              }
            </ul>
          }
          <p role="status" data-testid="st-devices-status" [class]="deviceNote()?.tone ?? 'muted'">
            {{ deviceNote() ? say(deviceNote()) : t().stRevokeHint }}
          </p>
          <nerv-browser-sign-ins />
        </section>
        <!-- The Workshop's one saved Show done, the same value as its views and the Summary's switch. -->
        <section class="block workshop" data-testid="st-workshop" [attr.aria-label]="t().stWorkshop">
          <h3>{{ t().stWorkshop }}</h3>
          <bx-toggle
            data-testid="st-show-done"
            [checked]="views().showDone"
            (checkedChange)="viewsStore.set({ showDone: $event })"
            >{{ t().wgShowDone }}</bx-toggle
          >
          <p class="meta">{{ t().stShowDoneHelp }}</p>
        </section>
      </div>
      <bx-disclosure class="advanced" [summary]="t().stAdvanced">
        <p class="actions">
          <button type="button" class="open" data-testid="st-reload" [disabled]="reloading()" (click)="reload()">{{ t().stReload }}</button>
          <span role="status" data-testid="st-reload-status" [class]="reloadNote()?.tone ?? 'muted'">{{ say(reloadNote()) }}</span>
        </p>
        <p class="meta">{{ t().stReloadHelp }}</p>
      </bx-disclosure>
    </bx-card>
  `,
  styles: `
    :host {
      display: block;
      font-size: 0.85rem;
    }
    .ok {
      color: var(--ok);
    }
    .warn {
      color: var(--warn);
    }
    .danger {
      color: var(--danger);
    }
    .muted,
    .meta {
      color: var(--muted);
    }
    p {
      margin: 4px 0;
    }
    h3 {
      font-size: 0.85rem;
      margin: 0 0 6px;
    }
    .cols {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
      gap: 12px;
    }
    .block {
      min-width: 0;
    }
    .grid {
      display: grid;
      grid-template-columns: fit-content(55%) minmax(0, 1fr);
      gap: 4px 8px;
      align-items: center;
    }
    form {
      container-type: inline-size;
    }
    /* No room for both quiet hours, or the brief's switch and time, beside their label: it stands above them. */
    @container (max-width: 25em) {
      .pair {
        grid-column: 1 / -1;
      }
    }
    .hour {
      display: flex;
      gap: 4px;
      align-items: center;
      flex-wrap: wrap;
    }
    input,
    select {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 6px;
      font: inherit;
      max-width: 100%;
    }
    /* The page's own fields stand under their labels and fill the row (styles.css). */
    input,
    label {
      margin: 0;
    }
    /* Never narrower than its time, which some systems draw wider: in a narrow form its label stands above. */
    input[type='time'] {
      flex: 1 0 auto;
      width: auto;
      max-width: none;
    }
    input[type='number'] {
      width: 4em;
    }
    /* Four digits and the arrows. */
    input[data-field='channelFreshSeconds'] {
      width: calc(4ch + 34px);
    }
    @media (max-width: 850px), (pointer: coarse) {
      input,
      select {
        font-size: var(--control-font, 16px);
      }
    }
    .open {
      background: var(--panel2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 8px;
      cursor: pointer;
    }
    .open:hover,
    .open:focus-visible {
      border-color: var(--accent);
    }
    .open.danger {
      color: var(--danger);
    }
    .actions,
    .head {
      display: flex;
      gap: 6px;
      align-items: center;
      flex-wrap: wrap;
    }
    .head {
      justify-content: space-between;
    }
    .devices {
      list-style: none;
      margin: 4px 0;
      padding: 0;
    }
    .devices li {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      padding: 4px 0;
      border-bottom: 1px solid var(--border);
      overflow-wrap: anywhere;
    }
    .qr {
      width: 160px;
      height: 160px;
    }
    .qr rect {
      fill: var(--qr-paper);
    }
    .qr path {
      fill: var(--qr-ink);
    }
    .code {
      letter-spacing: 0.1em;
    }
  `,
})
export class SettingsPanel {
  private readonly session = inject(Session);
  protected readonly HOURS = HOURS;
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly w = computed(() => SETTINGS_WORDS[this.language.lang()]);
  protected readonly SYNC_THRESHOLD = SYNC_THRESHOLD;

  private readonly policy = signal<unknown>(null);
  private readonly schedule = signal<unknown>(null);
  /** F-110-T05: GET /api/settings/common; null on a base that is not on the Kaji line. */
  private readonly common = signal<unknown>(null);
  protected readonly sources = computed(() => settingSources(this.common(), this.language.lang()));
  protected readonly isMain = computed(() => (this.common() as { main?: unknown } | null)?.main === true);
  protected readonly everyBase = signal(false);
  private readonly edited = signal<SettingsDraft | null>(null);
  /** What the service said last. */
  private readonly read = computed(() => settingsModel(this.policy(), this.schedule()));
  protected readonly draft = computed(() => this.edited() ?? this.read());
  protected readonly dirty = computed(() => this.edited() !== null);
  protected readonly busy = signal(false);
  /** Nothing can be changed before what is saved is known: Apply would write the form's defaults over it. */
  protected readonly unread = signal<'' | 'reading' | 'failed'>('reading');
  protected readonly off = computed(() => this.busy() || this.unread() !== '');
  protected readonly saveNote = signal<Note>(null);
  protected readonly reloading = signal(false);
  protected readonly reloadNote = signal<Note>(null);
  protected readonly devices = signal<Device[] | null>(null);
  protected readonly deviceNote = signal<Note>(null);
  protected readonly confirming = signal('');
  private readonly pairAnswer = signal<unknown>(null);
  protected readonly pairing = computed(() => {
    const a = this.pairAnswer();
    return a ? pairingView(a, location.hostname, this.language.lang()) : null;
  });
  private expiry: ReturnType<typeof setTimeout> | undefined;
  protected readonly viewsStore = inject(WorkshopViewsStore);
  protected readonly views = this.viewsStore.views;

  constructor() {
    void this.viewsStore.read();
    void this.load();
    void this.loadDevices();
    inject(DestroyRef).onDestroy(() => clearTimeout(this.expiry));
  }

  protected say(note: Note): string {
    if (!note) return '';
    return [note.key ? this.t()[note.key] : '', note.text ?? ''].filter(Boolean).join(' ');
  }

  protected line(d: Device): string {
    return deviceLine(d, this.language.lang());
  }

  protected async load(): Promise<void> {
    this.unread.set('reading');
    void this.loadCommon();
    this.unread.set((await this.readSaved()) ? '' : 'failed');
  }

  private async loadCommon(): Promise<void> {
    this.common.set(await this.ask('settings/common').catch(() => null));
  }

  /** False when NERV did not say both. */
  private async readSaved(): Promise<boolean> {
    try {
      const [policy, schedule] = await Promise.all([this.ask('update/policy'), this.ask('settings/schedule')]);
      this.policy.set(policy);
      this.schedule.set(schedule);
      return true;
    } catch {
      return false;
    }
  }

  /** A call that gives up after ANSWER_MS: whether a change was saved is then not known. */
  private ask(path: string, init?: RequestInit): Promise<unknown> {
    return new Promise((done, failed) => {
      const late = setTimeout(() => failed(new Error(this.w().late)), ANSWER_MS);
      void this.session
        .request(path, init)
        .then(done, failed)
        .finally(() => clearTimeout(late));
    });
  }

  private nameOf(setting: ReturnType<typeof settingsRebase>['clash'][number]): string {
    if (setting === 'channelFreshSeconds') return this.w().fresh;
    const other = { enabled: 'stAutomatic', mode: 'stMode', brief: 'stBrief', timeZone: 'stTimeZone' } as const;
    return this.t()[
      setting in other ? other[setting as keyof typeof other] : HOURS.flat().find((h) => h.key === setting)!.label
    ];
  }

  /** The form's values as typed: the draft follows every change until Apply saves it. */
  protected edit(form: HTMLFormElement): void {
    const field = (name: string) => form.querySelector<HTMLInputElement>(`[data-field="${name}"]`)!;
    const num = (name: string) => Number(field(name).value);
    this.edited.set({
      enabled: field('enabled').checked,
      mode: field('mode').value === 'notify' ? 'notify' : 'apply',
      checkHour: num('checkHour'),
      applyHour: num('applyHour'),
      quietFrom: num('quietFrom'),
      quietUntil: num('quietUntil'),
      briefEnabled: field('briefEnabled').checked,
      briefAt: field('briefAt').value || '08:00',
      timeZone: field('timeZone').value.trim(),
      channelFreshSeconds: num('channelFreshSeconds'),
    });
    this.saveNote.set(null);
  }

  protected async save(form: HTMLFormElement): Promise<void> {
    if (this.off()) return;
    this.edit(form);
    const problem = settingsProblem(this.draft(), this.language.lang());
    if (problem) {
      this.saveNote.set({ tone: 'danger', text: problem });
      return;
    }
    this.busy.set(true);
    this.saveNote.set(null);
    const saved: string[] = [];
    try {
      const before = this.read();
      if (!(await this.readSaved())) throw new Error(this.w().notSent);
      const { draft, clash } = settingsRebase(this.draft(), before, this.read());
      this.edited.set(draft);
      if (clash.length) throw new Error(this.w().clash(clash.map((c) => this.nameOf(c)).join(', ')));
      const send = settingsToSend(draft, this.read(), this.policy());
      // F-110-T05: on the main base, "every base" saves the schedule and brief as common values first, so the writes
      // below match what is now in force and pin no override here.
      if (this.isMain() && this.everyBase()) {
        const common = commonWrite(settingsWrites(draft, this.policy()));
        await this.ask('settings/common', { method: 'PUT', body: JSON.stringify(common) });
        saved.push(this.w().everyBase);
      }
      if (send.policy) {
        const r = (await this.ask('update/policy', { method: 'POST', body: JSON.stringify(send.policy) })) as object;
        this.policy.set({ ...(this.policy() as object), ...r });
        saved.push(this.t().stUpdates);
      }
      if (send.schedule)
        this.schedule.set(await this.ask('settings/schedule', { method: 'PUT', body: JSON.stringify(send.schedule) }));
      void this.loadCommon();
      this.edited.set(null);
      this.saveNote.set({ tone: 'ok', key: 'stSaved' });
    } catch (e) {
      const partly = saved.length ? this.w().partly(saved.join(', ')) + ' ' : '';
      this.saveNote.set({ tone: 'danger', text: partly + (e as Error).message });
    } finally {
      this.busy.set(false);
    }
  }

  protected async clearOverride(item: ReturnType<typeof settingSources>[number]): Promise<void> {
    if (this.off()) return;
    this.busy.set(true);
    this.saveNote.set(null);
    try {
      await this.ask('settings/common/overrides/' + encodeURIComponent(item.key), { method: 'DELETE' });
      await Promise.all([this.readSaved(), this.loadCommon()]);
      this.saveNote.set({ tone: 'ok', text: this.w().cleared(item.label) });
    } catch (e) {
      this.saveNote.set({ tone: 'danger', text: (e as Error).message });
    } finally {
      this.busy.set(false);
    }
  }

  protected async reload(): Promise<void> {
    if (this.reloading()) return;
    this.reloading.set(true);
    this.reloadNote.set(null);
    try {
      await this.session.request('models/reload', { method: 'POST' });
      this.reloadNote.set({ tone: 'ok', key: 'stReloaded' });
    } catch (e) {
      this.reloadNote.set({ tone: 'danger', key: 'stNotReloaded', text: (e as Error).message });
    } finally {
      this.reloading.set(false);
    }
  }

  protected async loadDevices(): Promise<void> {
    this.deviceNote.set(null);
    try {
      this.devices.set(((await this.session.request('devices')) as { devices?: Device[] }).devices ?? []);
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) return;
      this.devices.set(this.devices() ?? []);
      this.deviceNote.set({ tone: 'danger', text: (e as Error).message });
    }
  }

  protected async pair(): Promise<void> {
    clearTimeout(this.expiry);
    try {
      const p = (await this.session.request('device/codes', {
        method: 'POST',
        body: JSON.stringify({ base: location.origin }),
      })) as { expiresAt: number };
      this.pairAnswer.set(p);
      this.expiry = setTimeout(
        () => this.pairAnswer.set({ expired: true }),
        Math.max(0, Math.min(p.expiresAt - Date.now(), 2147483647)),
      );
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) return;
      const status = e instanceof RequestError ? e.status : 0;
      this.pairAnswer.set({ error: pairingRefusal(status, (e as Error).message, this.language.lang()) });
    }
  }

  protected async revoke(d: Device): Promise<void> {
    this.confirming.set('');
    try {
      await this.session.request('devices/' + encodeURIComponent(d.id), { method: 'DELETE' });
      if (d.current) return;
      this.deviceNote.set({ tone: 'ok', key: 'stRevoked', text: `${d.name}.` });
    } catch (e) {
      if (e instanceof RequestError && e.status === 401) return;
      this.deviceNote.set({ tone: 'danger', text: (e as Error).message });
    }
    const note = this.deviceNote();
    await this.loadDevices();
    this.deviceNote.set(note);
  }
}
