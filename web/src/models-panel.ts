import { retiresText } from './model-label.ts';
import { Component, computed, inject, linkedSignal, signal } from '@angular/core';
import {
  strengthRank,
  type CatalogueModel,
  type ModelCatalogue,
  type ModelCategory,
  type RoleParams,
} from '../../src/model-catalogue-types.ts';
import {
  firstReplyRows,
  KEEP_LOADED_CHOICES,
  keepLoadedChange,
  keepLoadedValue,
} from '../../src/model-settings-view.ts';
import type { ModelSetup } from '../../src/model-setup.ts';
import { ChangeExplains } from './change-explains.ts';
import { CloudRouteSection } from './cloud-route.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { ModelRoute } from './model-route.ts';
import { Session } from './session.ts';
import { SubscriptionRouteSection, subscriptionOptions } from './subscription-route.ts';
import { ThemeService } from './theme.ts';
import {
  BxCard,
  BxCombobox,
  BxSelect,
  type ComboboxOption,
  type ComboboxSort,
  type SelectOption,
} from '@voidbrain/bricks/components';

interface PilotRow {
  readonly id: string;
  readonly name: string;
  readonly domain: string;
  readonly model: string;
  readonly retired?: boolean;
}

const CONSULTANT_OFF = '__off__';

/** A picker's value, `route:model`, as the settings take it. */
function routed(encoded: string): { route: string; model: string } {
  const [, route = 'local', model = encoded] = /^(local|cloud|subscription):(.*)$/.exec(encoded) ?? [];
  return { route, model };
}

function modelHint(model: CatalogueModel, cloudOffLabel?: string, priceText?: string): string | undefined {
  const parts: string[] = [];
  if (model.parameters) parts.push(model.parameters);
  if (model.strength) {
    const pct = Math.round(model.strength.passRate * 100);
    parts.push(`${pct}% (${model.strength.passed}/${model.strength.total})`);
  }
  if (priceText) parts.push(priceText);
  if (cloudOffLabel) parts.push(cloudOffLabel);
  return parts.length ? parts.join(' · ') : undefined;
}

/**
 * F-130-T25: bx-combobox keeps groups in the order given and sorts inside each, so the options come in the chosen sort:
 * each category then follows its first model, as with NERV's former combobox (F-161-T02: A to Z or strongest first).
 */
function inSortOrder(options: ComboboxOption[], sort: ComboboxSort): ComboboxOption[] {
  if (sort === 'given') return options;
  return [...options].sort(
    (a, b) =>
      (sort === 'rank' ? (b.rank ?? -Infinity) - (a.rank ?? -Infinity) : 0) ||
      a.label.localeCompare(b.label, undefined, { sensitivity: 'base' }),
  );
}

/**
 * F-161-T02: Settings panel for role models and specialist pilots (GET /api/models/catalogue, PUT /api/models,
 * PATCH /api/pilots/:id/model). F-130-T40: Keep loaded, first replies, cloud route, Ollama. F-158-T03: routing graph.
 */
@Component({
  selector: 'nerv-models-panel',
  imports: [BxCard, BxCombobox, BxSelect, CloudRouteSection, ModelRoute, SubscriptionRouteSection],
  template: `
    <bx-card class="nerv-panel" flow [heading]="eva() ? t().mdlTitleEva : t().mdlTitle" headingId="dash-models">
      <span bx-card-meta class="meta">
        @if (statusText(); as st) {
          <span role="status">{{ st }}</span>
        }
      </span>
      <p class="meta">{{ t().mdlHint }}</p>
      @if (!loaded()) {
        <p class="meta">{{ t().mdlLoading }}</p>
      } @else if (unread(); as err) {
        <p role="alert" class="warn">{{ t().mdlUnread }} {{ err }}</p>
      } @else {
        @if (ollamaWarning(); as warn) {
          <p role="alert" class="warn">{{ t().mdlOllamaDown }} {{ warn }}</p>
        }
        @if (problem(); as err) {
          <p role="alert" class="warn">{{ t().mdlFailed }} {{ err }}</p>
        }
        <div class="sections">
          <section class="group-block" [attr.aria-label]="t().mdlRoles">
            <h3>{{ t().mdlRoles }}</h3>
            <div class="menus">
              <div class="menu-row" data-role="misato">
                <label class="field-label" for="mdl-misato">{{ t().mdlMisato }}</label>
                <bx-combobox
                  inputId="mdl-misato"
                  [listboxLabel]="t().mdlMisato"
                  [options]="misatoOptions()"
                  [value]="misatoSelected()"
                  [(sort)]="sort"
                  [disabled]="busy() !== ''"
                  [placeholder]="t().mdlFilterPlaceholder"
                  [emptyText]="t().mdlEmpty"
                  [sortLabel]="t().mdlSortLabel"
                  [sortGivenLabel]="t().mdlSortGiven"
                  [sortAlphaLabel]="t().mdlSortAlpha"
                  [sortRankLabel]="t().mdlSortStrongest"
                  (valueChange)="misatoSelected.set($event); setMisato($event)"
                />
                @if (misatoParamsText(); as params) {
                  <p class="meta role-params">{{ params }}</p>
                }
              </div>
              <div class="menu-row" data-role="casper">
                <label class="field-label" for="mdl-casper">{{ t().mdlCasper }}</label>
                <bx-combobox
                  inputId="mdl-casper"
                  [listboxLabel]="t().mdlCasper"
                  [options]="casperOptions()"
                  [value]="casperSelected()"
                  [(sort)]="sort"
                  [disabled]="busy() !== ''"
                  [placeholder]="t().mdlFilterPlaceholder"
                  [emptyText]="t().mdlEmpty"
                  [sortLabel]="t().mdlSortLabel"
                  [sortGivenLabel]="t().mdlSortGiven"
                  [sortAlphaLabel]="t().mdlSortAlpha"
                  [sortRankLabel]="t().mdlSortStrongest"
                  (valueChange)="casperSelected.set($event); setCasper($event)"
                />
              </div>
              <div class="menu-row" data-role="consultant">
                <label class="field-label" for="mdl-consultant">{{ t().mdlConsultant }}</label>
                <bx-combobox
                  inputId="mdl-consultant"
                  [listboxLabel]="t().mdlConsultant"
                  [options]="consultantOptions()"
                  [value]="consultantSelected()"
                  [(sort)]="sort"
                  [disabled]="busy() !== ''"
                  [placeholder]="t().mdlFilterPlaceholder"
                  [emptyText]="t().mdlEmpty"
                  [sortLabel]="t().mdlSortLabel"
                  [sortGivenLabel]="t().mdlSortGiven"
                  [sortAlphaLabel]="t().mdlSortAlpha"
                  [sortRankLabel]="t().mdlSortStrongest"
                  (valueChange)="consultantSelected.set($event); setConsultant($event)"
                />
                @if (consultantParamsText(); as params) {
                  <p class="meta role-params">{{ params }}</p>
                }
              </div>
            </div>
          </section>
          <section class="group-block" [attr.aria-label]="t().mdlPilots">
            <h3>{{ t().mdlPilots }}</h3>
            @if (pilots().length) {
              <div class="menus">
                @for (p of pilots(); track p.id) {
                  <div class="menu-row" [attr.data-pilot]="p.id">
                    <label class="field-label" [attr.for]="'mdl-pilot-' + p.id">{{ pilotLabel(p) }}</label>
                    <bx-combobox
                      [inputId]="'mdl-pilot-' + p.id"
                      [listboxLabel]="pilotLabel(p)"
                      [options]="pilotOptionsFor(p.model)"
                      [value]="pilotSelected()[p.id] ?? p.model"
                      [(sort)]="sort"
                      [disabled]="busy() !== ''"
                      [placeholder]="t().mdlFilterPlaceholder"
                      [emptyText]="t().mdlEmpty"
                      [sortLabel]="t().mdlSortLabel"
                      [sortGivenLabel]="t().mdlSortGiven"
                      [sortAlphaLabel]="t().mdlSortAlpha"
                      [sortRankLabel]="t().mdlSortStrongest"
                      (valueChange)="onPilotLocalValue(p.id, $event); setPilotModel(p.id, $event)"
                    />
                  </div>
                }
              </div>
            } @else {
              <p class="meta">{{ t().mdlNoPilots }}</p>
            }
          </section>
          <section class="group-block" [attr.aria-label]="t().mdlRunning">
            <h3>{{ t().mdlRunning }}</h3>
            <p class="meta" data-setting="local">{{ localText() }}</p>
            @if (setup()?.models?.local) {
              <div class="menu-row" data-setting="keep-loaded">
                <label class="field-label" for="mdl-keep-loaded">{{ t().mdlKeepLoaded }}</label>
                <bx-select
                  selectId="mdl-keep-loaded"
                  [options]="keepLoadedOptions()"
                  [value]="keepLoaded()"
                  [disabled]="busy() !== ''"
                  (valueChange)="keepLoaded.set($event); setKeepLoaded($event)"
                />
                <p class="meta">{{ t().mdlKeepLoadedWarning }}</p>
              </div>
            }
            <div class="menu-row" data-setting="first-reply">
              <p class="field-label">{{ t().mdlFirstReply }}</p>
              @for (row of firstReplies(); track row.model) {
                <p class="meta">{{ row.model }}: {{ row.text }}</p>
              } @empty {
                <p class="meta">{{ t().mdlFirstReplyNone }}</p>
              }
            </div>
            @if (catalogue()?.cloud; as cloud) {
              <nerv-cloud-route
                [enabled]="cloud.enabled"
                [hasKey]="cloud.hasKey"
                [categories]="setup()?.models?.cloud?.categories"
                [disabled]="busy() !== ''"
                (toggleEnabled)="setCloud($event)"
                (toggleCode)="setCloudCode($event)"
              />
              <nerv-subscription-route
                [catalogue]="catalogue()"
                [disabled]="busy() !== ''"
                (toggleEnabled)="saveModels('subscription', { subscription: { enabled: $event } })"
              />
            }
          </section>
        </div>
        <nerv-model-route [refresh]="routingTick()" />
      }
    </bx-card>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    .meta {
      margin: 0 0 8px;
      font-size: 13px;
      color: var(--muted);
    }
    .warn {
      margin: 0 0 10px;
      font-size: 13px;
      color: var(--warn);
      overflow-wrap: anywhere;
    }
    .sections {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
      gap: 16px;
      min-width: 0;
    }
    .group-block {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 10px;
      align-content: start;
      min-width: 0;
    }
    h3 {
      margin: 0;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .menus {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 12px;
      min-width: 0;
    }
    .menu-row {
      min-width: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
    }
    .group-block p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .field-label {
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    .role-params {
      margin: 4px 0 0;
      overflow-wrap: anywhere;
    }
  `,
})
export class ModelsPanel {
  private readonly session = inject(Session);
  private readonly theme = inject(ThemeService);
  private readonly feed = inject(LiveFeed);
  private readonly explains = inject(ChangeExplains);
  private readonly language = inject(Language);
  protected readonly t = this.language.t;
  protected readonly eva = computed(() => this.theme.choice().theme === 'eva');
  /** Why the models could not be read; empty once they were. */
  protected readonly unread = signal('');
  protected readonly loaded = signal(false);
  protected readonly catalogue = signal<ModelCatalogue | null>(null);
  protected readonly setup = signal<ModelSetup | null>(null);
  protected readonly pilots = signal<PilotRow[]>([]);
  protected readonly sort = signal<ComboboxSort>('alpha');
  protected readonly busy = signal('');
  protected readonly problem = signal('');
  protected readonly saved = signal(false);
  protected readonly routingTick = signal(0);
  protected readonly ollamaWarning = computed(() => {
    const cat = this.catalogue();
    return cat && !cat.ollama.reachable ? (cat.ollama.error ?? cat.ollama.url) : '';
  });
  protected readonly statusText = computed(() => {
    const t = this.t();
    if (this.busy()) return t.mdlSaving;
    if (this.saved()) return t.mdlSaved;
    return '';
  });

  protected readonly misatoValue = computed(() => {
    const m = this.catalogue()?.roles.misato;
    return m ? `${m.route}:${m.model}` : '';
  });

  protected readonly casperValue = computed(() => this.catalogue()?.roles.casper?.model ?? '');

  /** F-154-T05: the parameters each role carries, in plain words beside its route (unset stays out). */
  protected readonly misatoParamsText = computed(() => this.paramsText(this.catalogue()?.roles.misato?.params));
  protected readonly consultantParamsText = computed(() => this.paramsText(this.catalogue()?.roles.consultant?.params));

  private paramsText(p?: RoleParams): string {
    if (!p) return '';
    const t = this.t();
    return [
      ...(p.effort !== undefined ? [`${t.mdlEffort}: ${p.effort}`] : []),
      ...(p.think !== undefined ? [p.think ? t.mdlThinkingOn : t.mdlThinkingOff] : []),
      ...(p.numPredict !== undefined ? [`${t.mdlReplyCap}: ${p.numPredict}`] : []),
      ...(p.numCtx !== undefined ? [`${t.mdlContext}: ${p.numCtx}`] : []),
      ...(p.temperature !== undefined ? [`${t.mdlTemperature}: ${p.temperature}`] : []),
    ].join(' · ');
  }

  protected readonly consultantValue = computed(() => {
    const c = this.catalogue()?.roles.consultant;
    return c ? `${c.route}:${c.model}` : CONSULTANT_OFF;
  });

  protected readonly misatoSelected = linkedSignal(() => this.misatoValue());
  protected readonly casperSelected = linkedSignal(() => this.casperValue());
  protected readonly consultantSelected = linkedSignal(() => this.consultantValue());
  protected readonly pilotSelected = linkedSignal<Record<string, string>>(() =>
    Object.fromEntries(this.pilots().map((p) => [p.id, p.model])),
  );

  protected readonly keepLoaded = linkedSignal(() => keepLoadedValue(this.setup()?.models.local));
  /** 15 minutes to 24 hours, then Always; a duration set in a terminal is listed too. */
  protected readonly keepLoadedOptions = computed<SelectOption[]>(() => {
    const t = this.t();
    const saved = keepLoadedValue(this.setup()?.models.local);
    const choices = KEEP_LOADED_CHOICES.includes(saved) ? KEEP_LOADED_CHOICES : [saved, ...KEEP_LOADED_CHOICES];
    return choices.map((value) => ({
      value,
      label:
        value === 'always'
          ? t.mdlAlways
          : t.mdlAfterReply.replace('{time}', value.replace(/^(\d+)m$/, '$1 min').replace(/^(\d+)([hs])$/, '$1 $2')),
    }));
  });

  /** How many local models there are (not while Ollama does not answer) and its address. */
  protected readonly localText = computed(() => {
    const cat = this.catalogue();
    if (!cat) return '';
    const t = this.t();
    const count = cat.models.filter((m) => m.route === 'local').length;
    return [...(cat.ollama.reachable ? [`${t.mdlLocalCount}: ${count}`] : []), `Ollama: ${cat.ollama.url}`].join(' · ');
  });

  protected readonly firstReplies = computed(() => {
    const t = this.t();
    const part = (name: string, ms: number | null, samples: number) =>
      ms === null
        ? `${name}: ${t.mdlNotMeasured}`
        : `${name}: ${(ms / 1000).toFixed(1).replace('.', t.decimalMark)} s (${samples} ${samples === 1 ? t.mdlReply : t.mdlReplies})`;
    return firstReplyRows(this.feed.firstToken()).map((r) => ({
      model: r.model,
      text: `${part(t.mdlCold, r.coldMs, r.coldSamples)} · ${part(t.mdlWarm, r.warmMs, r.warmSamples)}`,
    }));
  });

  protected readonly localOptions = computed<ComboboxOption[]>(() => {
    const cat = this.catalogue();
    if (!cat) return [];
    return inSortOrder(
      cat.models
        .filter((m) => m.route === 'local')
        .map((m) => ({
          value: m.name,
          label: m.name,
          group: this.categoryLabel(m.category),
          rank: strengthRank(m),
          hint: modelHint(m),
        })),
      this.sort(),
    );
  });

  /** F-154-T03: every model the catalogue offers, local and the three cloud Claude models, with prices where known. */
  private modelOptions(): ComboboxOption[] {
    const cat = this.catalogue();
    if (!cat) return [];
    const t = this.t();
    const options = cat.models.map((m) => {
      const isCloud = m.route === 'cloud';
      const cloudOff = isCloud && !cat.cloud.enabled;
      return {
        value: `${m.route}:${m.name}`,
        label: m.name,
        group: isCloud ? t.mdlCatCloud : this.categoryLabel(m.category),
        rank: strengthRank(m),
        hint:
          [retiresText(m.retirement, t), modelHint(m, cloudOff ? t.mdlCloudOff : undefined, this.priceText(m))]
            .filter(Boolean)
            .join(' · ') || undefined,
        disabled: cloudOff,
      };
    });
    return inSortOrder(options, this.sort());
  }

  /** The price snapshot in plain words: in/out per million tokens, only when the owner has one for this model. */
  private priceText(m: CatalogueModel): string | undefined {
    const p = m.price;
    if (!p) return undefined;
    const t = this.t();
    const sym = p.currency === 'USD' ? '$' : p.currency === 'EUR' ? '€' : `${p.currency} `;
    const fmt = (n: number) => `${sym}${n.toFixed(2)}`;
    return `${t.mdlPriceIn} ${fmt(p.input)} · ${t.mdlPriceOut} ${fmt(p.output)} (${t.mdlPerMillion})`;
  }

  protected readonly misatoOptions = computed<ComboboxOption[]>(() => {
    const opts = [...this.modelOptions(), ...subscriptionOptions(this.catalogue(), this.language.lang())];
    const current = this.misatoValue();
    if (current && !opts.some((o) => o.value === current)) {
      opts.unshift({ value: current, label: routed(current).model });
    }
    return opts;
  });

  protected readonly casperOptions = computed<ComboboxOption[]>(() => this.withFallback(this.casperValue()));

  protected readonly consultantOptions = computed<ComboboxOption[]>(() => {
    const current = this.consultantValue();
    // B-525: bx-combobox lists ungrouped options after grouped ones and keeps groups in the order given, so Off
    // takes a first group of its own to stay on top.
    const off = this.t().mdlConsultantOff;
    const opts: ComboboxOption[] = [{ value: CONSULTANT_OFF, label: off, group: off }];
    opts.push(...this.modelOptions());
    if (current && current !== CONSULTANT_OFF && !opts.some((o) => o.value === current)) {
      opts.push({ value: current, label: routed(current).model });
    }
    return opts;
  });

  constructor() {
    void this.load();
  }

  protected pilotLabel(pilot: PilotRow): string {
    const base = pilot.domain ? `${pilot.name} (${pilot.domain})` : pilot.name;
    return pilot.retired ? `${base} · ${this.t().mdlRetired}` : base;
  }

  protected pilotOptionsFor(currentModel: string): ComboboxOption[] {
    return this.withFallback(currentModel);
  }

  protected onPilotLocalValue(pilotId: string, model: string): void {
    this.pilotSelected.update((prev) => ({ ...prev, [pilotId]: model }));
  }

  protected async setMisato(encoded: string): Promise<void> {
    await this.saveModels('misato', { misato: routed(encoded) });
  }

  protected async setCasper(model: string): Promise<void> {
    await this.saveModels('casper', { casper: { model } });
  }

  protected async setConsultant(encoded: string): Promise<void> {
    if (encoded === CONSULTANT_OFF) {
      await this.saveModels('consultant', { consultant: null });
      return;
    }
    await this.saveModels('consultant', { consultant: routed(encoded) });
  }

  protected async setKeepLoaded(choice: string): Promise<void> {
    await this.saveModels('keep-loaded', { warm: keepLoadedChange(choice) });
  }

  protected async setCloud(enabled: boolean): Promise<void> {
    await this.saveModels('cloud', { cloud: { enabled } });
  }

  protected async setCloudCode(allow: boolean): Promise<void> {
    await this.saveModels('cloud:code', {
      cloud: { categories: { code: allow ? 'allow' : 'deny' } },
    });
  }

  protected async setPilotModel(pilotId: string, model: string): Promise<void> {
    this.busy.set('pilot:' + pilotId);
    this.problem.set('');
    this.saved.set(false);
    try {
      const res = (await this.session.request(`pilots/${encodeURIComponent(pilotId)}/model`, {
        method: 'PATCH',
        body: JSON.stringify({ model }),
      })) as { pilots: PilotRow[] };
      this.pilots.set(res.pilots);
      this.saved.set(true);
      this.routingTick.update((n) => n + 1);
    } catch (e) {
      this.problem.set(e instanceof Error ? e.message : 'Request failed');
      await this.refreshPilots();
      this.pilotSelected.set(Object.fromEntries(this.pilots().map((p) => [p.id, p.model])));
    } finally {
      this.busy.set('');
    }
  }

  private async load(): Promise<void> {
    try {
      const [cat, setup, pilotRes] = await Promise.all([
        this.session.request('models/catalogue') as Promise<ModelCatalogue>,
        this.session.request('models') as Promise<ModelSetup>,
        this.session.request('pilots').catch(() => ({ pilots: [] })) as Promise<{ pilots?: PilotRow[] }>,
      ]);
      this.catalogue.set(cat);
      this.setup.set(setup);
      this.explains.applyCloud(setup?.models?.cloud);
      this.pilots.set(pilotRes.pilots ?? []);
    } catch (e) {
      this.unread.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      this.loaded.set(true);
    }
  }

  protected async saveModels(key: string, body: Record<string, unknown>): Promise<void> {
    this.busy.set(key);
    this.problem.set('');
    this.saved.set(false);
    try {
      await this.session.request('models', {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      this.saved.set(true);
    } catch (e) {
      this.problem.set(e instanceof Error ? e.message : 'Request failed');
    } finally {
      await this.refreshCatalogue();
      this.misatoSelected.set(this.misatoValue());
      this.casperSelected.set(this.casperValue());
      this.consultantSelected.set(this.consultantValue());
      this.keepLoaded.set(keepLoadedValue(this.setup()?.models.local));
      this.busy.set('');
    }
  }

  private async refreshCatalogue(): Promise<void> {
    try {
      const [cat, setup] = await Promise.all([
        this.session.request('models/catalogue') as Promise<ModelCatalogue>,
        this.session.request('models') as Promise<ModelSetup>,
      ]);
      this.catalogue.set(cat);
      this.setup.set(setup);
      this.explains.applyCloud(setup?.models?.cloud);
      this.routingTick.update((n) => n + 1);
    } catch {
      // Keep the last known catalogue if refresh fails.
    }
  }

  private async refreshPilots(): Promise<void> {
    try {
      const res = (await this.session.request('pilots')) as { pilots?: PilotRow[] };
      this.pilots.set(res.pilots ?? []);
    } catch {
      // Keep the last known pilots if refresh fails.
    }
  }

  private withFallback(current: string): ComboboxOption[] {
    const opts = [...this.localOptions()];
    if (current && !opts.some((o) => o.value === current)) {
      opts.unshift({ value: current, label: current });
    }
    return opts;
  }

  private categoryLabel(category: ModelCategory): string {
    const t = this.t();
    switch (category) {
      case 'coding':
        return t.mdlCatCoding;
      case 'vision':
        return t.mdlCatVision;
      case 'embedding':
        return t.mdlCatEmbedding;
      default:
        return t.mdlCatGeneral;
    }
  }
}
