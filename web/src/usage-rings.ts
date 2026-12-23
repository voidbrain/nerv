import { Component, DestroyRef, inject, signal } from '@angular/core';
import { BxRingMeter } from '@voidbrain/bricks/components';
import type { ApiGrantView, NoLimit, UsageView, UsageWindow } from '../../src/usage-allowance.ts';
import { formatDate, nearWhen, timeLeft } from '../../src/dates.ts';
import { Language } from './language.ts';
import { Session } from './session.ts';

/** The snapshots change when an agent session ends; a minute is often enough. */
const EVERY_MS = 60_000;

/**
 * F-170-T06 (owner 2026-12-03: "small donut for each metric (session 5 hours, week..) S and W inside"): on the header
 * line, each agent provider's allowance windows as 🧱 Bricks ring meters (bricks:F-026-T01): the filled arc is the share
 * used, the tick the even pace for the time gone, the tone ok, warn or danger against it; each ring is named in words
 * (its accessible name and tooltip), and each ring shows when it resets (B-439-T02: "↻ 5d 14h", the full date on hover). Nothing shows when no snapshot exists.
 */
@Component({
  selector: 'nerv-usage-rings',
  imports: [BxRingMeter],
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
              <span class="name" [title]="othersText(p.others)">{{ providerName(p.provider) }}</span>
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
                @for (w of p.windows; track w.bucket) {
                  @if (!w.stale) {
                    <bx-ring-meter
                      size="sm"
                      [value]="w.usedPercent"
                      [max]="100"
                      [threshold]="w.expectedPercent"
                      [text]="w.letter"
                      [tone]="w.tone"
                      [label]="ringLabel(providerName(p.provider), w)"
                    />
                    @if (w.resetsAt) {
                      <span class="age" data-testid="usage-reset" [title]="resetTitle(w.resetsAt)">↻ {{
                        timeLeft(w.resetsAt, now())
                      }}</span>
                    }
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
  `,
})
export class UsageRings {
  private readonly session = inject(Session);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly lang = this.language.lang;
  protected readonly formatDate = formatDate;
  protected readonly timeLeft = timeLeft;
  protected readonly view = signal<UsageView | null>(null);
  /** Refreshed with each load, so the countdown moves with the minute timer. */
  protected readonly now = signal(Date.now());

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

  /** B-439-T09: Antigravity's Claude and GPT windows, a line each on hover; the rings are Gemini's. */
  protected othersText(others: UsageWindow[] = []): string {
    return others
      .filter((w) => !w.stale)
      .map((w) => this.ringLabel(this.t().usAgyOthers, w))
      .join('\n');
  }

  protected providerName(id: string): string {
    return id.charAt(0).toUpperCase() + id.slice(1);
  }

  /** The full reset date on hover: "resets Wednesday 9 December 2026 01:00". */
  protected resetTitle(resetsAt: string): string {
    return this.t().usResets.replace('{d}', formatDate(resetsAt, this.language.lang()).full);
  }

  /** "Claude week: 27% used, 64% expected by now, resets Wednesday 9 December 2026 01:00". */
  protected ringLabel(name: string, w: UsageWindow): string {
    const t = this.t();
    const window =
      w.letter === 'S' ? t.usSession : w.letter === 'W' ? t.usWeek : w.letter === 'M' ? t.usMonth : w.bucket;
    const parts = [t.usUsed.replace('{n}', String(Math.round(w.usedPercent)))];
    if (w.expectedPercent !== null) parts.push(t.usExpected.replace('{n}', String(w.expectedPercent)));
    if (w.resetsAt) parts.push(t.usResets.replace('{d}', formatDate(w.resetsAt, this.language.lang()).full));
    return `${name} ${window}: ${parts.join(', ')}`;
  }
}
