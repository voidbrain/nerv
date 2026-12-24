import { Component, DestroyRef, inject, signal } from '@angular/core';
import { BxPopover, BxRingMeter } from '@voidbrain/bricks/components';
import type {
  ApiGrantView,
  NoLimit,
  UnknownWindow,
  UsageProvider,
  UsageView,
  UsageWindow,
} from '../../src/usage-allowance.ts';
import { formatDate, nearWhen, timeLeft } from '../../src/dates.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';
import { UsageReading } from './usage-reading.ts';

/** The snapshots change when an agent session ends; a minute is often enough. */
const EVERY_MS = 60_000;
/** The widest the panel of the other windows gets, as its style says. */
const PANEL_PX = 300;

type ShownWindow = UnknownWindow & { known: UsageWindow | null };

/**
 * F-170-T06 (owner 2026-12-03: "small donut for each metric (session 5 hours, week..) S and W inside"): on the header
 * line, each agent provider's allowance windows as 🧱 Bricks ring meters (bricks:F-026-T01): the filled arc is the share
 * used, the tick the even pace for the time gone, the tone ok, warn or danger against it; each ring is named in words
 * (its accessible name and tooltip), and each ring shows when it resets (B-439-T02: "↻ 5d 14h", the full date on hover). Nothing shows when no snapshot exists.
 */
@Component({
  selector: 'nerv-usage-rings',
  imports: [BxPopover, BxRingMeter],
  template: `
    @if (view(); as v) {
      @if (v.state === 'ready' && (v.providers.length || v.noLimit.length || v.apiCredit?.length)) {
        <ul class="usage" data-testid="usage-rings" [attr.aria-label]="t().usTitle">
          @for (g of v.apiCredit ?? []; track g.name) {
            <li data-testid="usage-api-grant" [attr.data-grant]="g.name">
              <span class="name">Claude API</span>
              <span class="age">{{ grantText(g) }}</span>
            </li>
          }
          @for (n of v.noLimit; track n.provider) {
            <li data-testid="usage-no-limit" [attr.data-provider]="n.provider">
              <span class="name">{{ providerName(n.provider) }}</span>
              <span class="age">{{ noLimitText(n) }}</span>
            </li>
          }
          @for (p of v.providers; track p.provider) {
            <li data-testid="usage-provider" [attr.data-provider]="p.provider">
              @if (othersLines(p.others); as lines) {
                <button
                  type="button"
                  class="name"
                  aria-controls="usage-others"
                  [attr.aria-expanded]="more.open()"
                  [title]="lines.join('\n')"
                  (click)="toward.set(room($event)); more.toggle()"
                >
                  {{ providerName(p.provider) }}
                </button>
                <bx-popover #more id="usage-others" [end]="toward()" [label]="t().usAgyOthers">
                  @for (line of lines; track line) {
                    <p>{{ line }}</p>
                  }
                </bx-popover>
              } @else {
                <span class="name">{{ providerName(p.provider) }}</span>
              }
              @if (p.silent) {
                <span class="age" data-testid="usage-silent" [title]="t().usSilentLong.replace('{c}', p.silent)">{{
                  t().usSilent
                }}</span>
              }
              @if (p.limitHit; as l) {
                <span class="age" data-testid="usage-limit-hit" [title]="formatDate(l.at, lang()).full">{{
                  limitText(l.at, l.resetAt)
                }}</span>
              } @else if (p.stale) {
                <span class="age" data-testid="usage-stale" [title]="formatDate(p.observedAt, lang()).full">{{
                  t().usNoReading.replace('{d}', formatDate(p.observedAt, lang()).short)
                }}</span>
              } @else {
                @for (w of shown(p); track w.bucket) {
                  <bx-ring-meter
                    size="sm"
                    [value]="w.known?.usedPercent ?? null"
                    [max]="100"
                    [threshold]="w.known?.expectedPercent ?? null"
                    [text]="w.letter"
                    [tone]="w.known?.tone ?? 'ok'"
                    [label]="ringLabel(providerName(p.provider), w)"
                  />
                  @if (!w.known) {
                    <span class="age" data-testid="usage-unknown">{{ t().usUnknown }}</span>
                  }
                  @if (w.resetsAt) {
                    <span class="age" data-testid="usage-reset" [title]="resetTitle(w.resetsAt)">↻ {{
                      timeLeft(w.resetsAt, now())
                    }}</span>
                  }
                }
              }
            </li>
          }
        </ul>
      }
    }
  `,
  styles: `
    .usage {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px 12px;
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: 12px;
      color: var(--muted);
      --bx-ok: var(--ok);
      --bx-warn: var(--warn);
      --bx-danger: var(--danger);
      --bx-text: var(--text);
      --bx-border: var(--border);
      --bx-surface-raised: var(--panel2);
      /* Bricks declares these on :root, so they keep its light colours unless declared again here. */
      --bx-ring-meter-track: var(--bx-border);
      --bx-meter-mark: var(--bx-text);
    }
    li {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .name {
      color: var(--text);
    }
    li {
      position: relative; /* its popover opens under it */
      --bx-accent: var(--accent);
    }
    button.name {
      min-height: 24px;
      padding: 0;
      border: 0;
      background: none;
      font: inherit;
      text-decoration: underline dotted;
      text-underline-offset: 3px;
      cursor: pointer;
    }
    button.name:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    bx-popover {
      max-inline-size: min(300px, calc(100vw - 64px)); /* no sideways scroll on the phone */
    }
    p {
      margin: 0;
    }
  `,
})
export class UsageRings {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly lang = this.language.lang;
  protected readonly formatDate = formatDate;
  protected readonly timeLeft = timeLeft;
  protected readonly view = inject(UsageReading).view;
  /** Refreshed with each load, so the countdown moves with the minute timer. */
  protected readonly now = signal(Date.now());
  /** The panel opens from its name's end edge when the screen has no room after its start edge. */
  protected readonly toward = signal(false);

  constructor() {
    void this.load();
    const timer = setInterval(() => void this.load(), EVERY_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(): Promise<void> {
    this.now.set(Date.now());
    try {
      this.view.set((await this.session.request('usage')) as UsageView);
    } catch (e) {
      this.view.set({ state: 'unavailable', reason: e instanceof Error ? e.message : '' });
    }
  }

  protected room(event: Event): boolean {
    const { left } = (event.currentTarget as HTMLElement).getBoundingClientRect();
    return left + PANEL_PX > document.documentElement.clientWidth;
  }

  /** "API credit (Max): $99.49 spent, $0.51 left · expires 25 Dec". */
  protected grantText(g: ApiGrantView): string {
    return this.t()
      .usGrant.replace('{name}', g.name)
      .replace('{spent}', g.spentUsd.toFixed(2))
      .replace('{left}', g.leftUsd.toFixed(2))
      .replace('{d}', formatDate(`${g.expires}T00:00:00.000Z`, this.language.lang()).short);
  }

  /** B-512-T01: "limit hit today 10:45, reset unknown", or "…, resets tomorrow 01:00" when the job says when. */
  protected limitText(at: string, resetAt: string | null): string {
    const when = (iso: string) => nearWhen(Date.parse(iso), this.now(), this.language.lang());
    const t = this.t();
    return `${t.usLimitHit.replace('{d}', when(at))}, ${resetAt ? t.usResets.replace('{d}', when(resetAt)) : t.usResetUnknown}`;
  }

  /** "no limit known", and why when NERV asked Antigravity: "no limit known: agy is signed out" (B-439-T09). */
  protected noLimitText(n: NoLimit): string {
    const t = this.t();
    if (n.reason === 'local') return t.usNoQuota;
    if (n.plan === 'cloud') return t.usCloudPlan;
    if (!n.why) return t.usNoLimit;
    const why = {
      missing: t.usAgyMissing,
      'signed-out': t.usAgySignedOut,
      'no-share': t.usAgyNoShare,
      failed: t.usAgyFailed,
    }[n.why];
    return `${t.usNoLimit}: ${why}`;
  }

  /** The windows that still hold, shortest first; one whose share is not known has no `known`. */
  protected shown(p: Pick<UsageProvider, 'windows' | 'unknown'>): ShownWindow[] {
    return [
      ...p.windows.filter((w) => !w.stale).map((known) => ({ ...known, known })),
      ...(p.unknown ?? []).map((w) => ({ ...w, known: null })),
    ].sort((a, b) => (p.unknown?.length ? (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity) : 0));
  }

  /** B-439-T09: Antigravity's Claude and GPT windows, a line each under its name; the rings are Gemini's. */
  protected othersLines(others: UsageProvider['others']): string[] | null {
    const lines = others ? this.shown(others).map((w) => this.ringLabel(this.t().usAgyOthers, w)) : [];
    return lines.length ? lines : null;
  }

  protected providerName(id: string): string {
    return id.charAt(0).toUpperCase() + id.slice(1);
  }

  /** The full reset date on hover: "resets Wednesday 9 December 2026 01:00". */
  protected resetTitle(resetsAt: string): string {
    return this.t().usResets.replace('{d}', formatDate(resetsAt, this.language.lang()).full);
  }

  /** "Claude week: 27% used, 64% expected by now, resets Wednesday 9 December 2026 01:00". */
  protected ringLabel(name: string, w: ShownWindow): string {
    const t = this.t();
    const window =
      w.letter === 'S' ? t.usSession : w.letter === 'W' ? t.usWeek : w.letter === 'M' ? t.usMonth : w.bucket;
    const parts = [w.known ? t.usUsed.replace('{n}', String(Math.round(w.known.usedPercent))) : t.usUnknown];
    if (w.known && w.known.expectedPercent !== null)
      parts.push(t.usExpected.replace('{n}', String(w.known.expectedPercent)));
    if (w.resetsAt) parts.push(t.usResets.replace('{d}', formatDate(w.resetsAt, this.language.lang()).full));
    return `${name} ${window}: ${parts.join(', ')}`;
  }
}
