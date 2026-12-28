import { Component, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import {
  BxAlert,
  BxButton,
  BxCard,
  BxFileDrop,
  BxFormField,
  BxInput,
  BxSelect,
  BxSpinner,
} from '@voidbrain/bricks/components';
import { BxModelViewer } from '@voidbrain/bricks/model-viewer';
import {
  aboutModel,
  MAX_COPIES,
  MAX_MODEL_BYTES,
  MODEL_REFUSALS,
  printPhrase,
  type DroppedModel,
  type ModelCheck,
  type ModelRefusal,
  type PrintChoices,
} from '../../src/model-view.ts';
import { toBase64 } from './files-upload.ts';
import { HomeChat } from './home-chat.ts';
import { HomeNeeds } from './home-needs.ts';
import { Language } from './language.ts';
import { LiveFeed } from './live-feed.ts';
import { MisatoChat } from './misato-chat.ts';
import { pageFeed } from './page-feed.ts';
import { PRINT_WORDS } from './print-words.ts';
import { RequestError, Session } from './session.ts';
import { SignIn } from './sign-in.ts';

/**
 * F-121-T13: the Print window (/print): drop a model, see what NERV read in it, choose the spool and the count, and ask
 * for the print. It starts nothing: the button says the request in the chat beside it, as the owner would, so the same
 * checks and the same card follow. What it draws is the STL NERV wrote, which is what is printed, not the dropped file.
 */
@Component({
  selector: 'nerv-print-page',
  imports: [
    BxAlert,
    BxButton,
    BxCard,
    BxFileDrop,
    BxFormField,
    BxInput,
    BxModelViewer,
    BxSelect,
    BxSpinner,
    HomeChat,
    HomeNeeds,
    RouterLink,
    SignIn,
  ],
  template: `
    <header>
      <a class="brand" routerLink="/">NERV</a>
      <h1>{{ w().title }}</h1>
      <p role="status">{{ page.label() }}</p>
    </header>
    <main>
      @if (!session.token()) {
        <nerv-sign-in />
      } @else {
        @if (page.problem(); as text) {
          <bx-alert tone="danger" announce="assertive">{{ text }}</bx-alert>
        }
        <div class="cols">
          <bx-card [heading]="w().title" [headingLevel]="2">
            <div class="stack">
              <p class="muted">{{ w().intro }}</p>
              <bx-file-drop accept=".stl,.3mf" [maxBytes]="maxBytes" [multiple]="false" [disabled]="busy()" [labels]="w()" (filesChosen)="take($event)" />
              @if (busy()) {
                <bx-spinner [label]="w().reading" />
              }
              @if (refused(); as why) {
                <bx-alert tone="danger" announce="assertive" data-testid="pr-refused">{{ why === 'failed' ? w().failed : w().refused[why] }}</bx-alert>
              }
              @if (model(); as m) {
                <bx-model-viewer [labels]="w().viewer" [label]="w().view.replace('{name}', m.about.file)" [fileName]="m.about.file" [data]="m.stl" />
                <p data-testid="pr-about" role="status">{{ w().saved.replace('{name}', m.about.file) }} {{ about(m.about) }} {{ w().bed }}</p>
                <bx-alert data-testid="pr-check" [tone]="m.check.ok ? 'info' : 'danger'" announce="polite">{{ m.check.text[lang()] }}</bx-alert>
                @let c = choices();
                @if (!m.check.ok) {
                  <!-- Said above: it cannot be printed like this. -->
                } @else if (!c) {
                  <bx-spinner [label]="w().looking" />
                } @else if (!offered().length) {
                  <bx-alert tone="warn">{{ w().nothing }}</bx-alert>
                } @else {
                  @if (c.printer === 'unread') {
                    <bx-alert tone="warn" announce="polite">{{ w().unread }}</bx-alert>
                  }
                  @if (other(); as material) {
                    <bx-alert data-testid="pr-other" tone="warn" announce="polite">{{ w().other.replace('{material}', material) }}</bx-alert>
                  }
                  <form novalidate (submit)="$event.preventDefault(); print(m.about)">
                    <bx-form-field class="wide" [label]="w().material" [error]="unchosen() ? w().pick : ''">
                      <bx-select data-testid="pr-material" [options]="options()" [(value)]="chosen" (valueChange)="unchosen.set(false)" />
                    </bx-form-field>
                    <bx-form-field [label]="w().count" [error]="wrong() ? w().countProblem : ''">
                      <bx-input data-testid="pr-count" type="number" inputMode="numeric" [min]="1" [max]="maxCopies" [(value)]="count" (valueChange)="wrong.set(false)" />
                    </bx-form-field>
                    <bx-button data-testid="pr-print" type="submit" variant="primary" [disabled]="chat.pending()">{{ w().print }}</bx-button>
                  </form>
                  @if (c.spools.length) {
                    <p class="muted">{{ w().listed }}</p>
                  }
                }
                <p class="muted" role="status">{{ asked() ? w().asked : '' }}</p>
              }
            </div>
          </bx-card>
          <div class="side">
            <nerv-home-needs [now]="page.now()" />
            <nerv-home-chat />
          </div>
        </div>
      }
    </main>
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-height: 100dvh;
      box-sizing: border-box;
      padding: 16px;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, sans-serif;
      font-size: 14px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 16px;
      align-items: baseline;
      padding: 8px 12px;
      margin: 0;
      background: var(--hdr-bg);
      color: var(--hdr-fg);
      border-radius: 6px;
    }
    header p {
      margin-inline-start: auto;
      font-size: 13px;
    }
    .brand {
      font-weight: 700;
      letter-spacing: 0.1em;
      color: inherit;
    }
    h1 {
      margin: 0;
      color: inherit;
      font-size: 14px;
      font-weight: 400;
      letter-spacing: normal;
    }
    p {
      margin: 0;
      color: inherit;
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    .muted {
      color: var(--muted);
      font-size: 13px;
    }
    .muted:empty {
      display: none;
    }
    main {
      max-width: none;
      padding: 0;
    }
    .cols {
      display: grid;
      grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
      gap: 16px;
      align-items: start;
    }
    .stack,
    .side {
      display: flex;
      flex-direction: column;
      gap: 16px;
      min-width: 0;
    }
    nerv-home-chat {
      min-height: 30rem;
    }
    form {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: end;
      margin: 0;
    }
    .wide {
      flex: 1 1 14rem;
    }
    a:focus-visible {
      outline: 3px solid var(--accent);
      outline-offset: 2px;
    }
    @media (max-width: 850px) {
      :host {
        padding: 10px;
      }
      .cols {
        grid-template-columns: minmax(0, 1fr);
      }
    }
  `,
})
export class PrintPage {
  protected readonly session = inject(Session);
  protected readonly chat = inject(MisatoChat);
  private readonly feed = inject(LiveFeed);
  private readonly language = inject(Language);
  protected readonly lang = this.language.lang;
  protected readonly page = pageFeed();
  protected readonly w = computed(() => PRINT_WORDS[this.language.lang()]);
  protected readonly maxBytes = MAX_MODEL_BYTES;
  protected readonly maxCopies = MAX_COPIES;

  protected readonly busy = signal(false);
  protected readonly refused = signal<ModelRefusal | 'failed' | null>(null);
  protected readonly model = signal<{ about: DroppedModel; check: ModelCheck; stl: ArrayBuffer } | null>(null);
  protected readonly choices = signal<PrintChoices | null>(null);
  protected readonly count = signal<number | null>(1);
  protected readonly wrong = signal(false);
  protected readonly asked = signal(false);
  /** The spools, or with none read the materials; a key is the place in `offered`. */
  protected readonly offered = computed(() => {
    const c = this.choices();
    if (!c) return [];
    return c.spools.length ? c.spools : c.materials.map((material) => ({ material, slot: undefined, text: undefined }));
  });
  protected readonly options = computed(() => [
    ...(this.other() ? [{ value: '', label: this.w().pick }] : []),
    ...this.offered().map((o, i) => ({ value: String(i), label: o.text?.[this.language.lang()] ?? o.material })),
  ]);
  /** F-121-T14: the file's own filament, when none of it is offered: said, never replaced. */
  protected readonly other = computed(() => {
    const material = this.model()?.about.material;
    return material && !this.offered().some((o) => o.material === material) ? material : '';
  });
  /** Each file starts at its own filament, or the first when it says none; the owner's choice then stays. */
  protected readonly chosen = linkedSignal(() => {
    const material = this.model()?.about.material;
    return this.other() ? '' : String(material ? this.offered().findIndex((o) => o.material === material) : 0);
  });
  protected readonly unchosen = signal(false);

  constructor() {
    this.chat.item.set('');
    effect(() => this.chat.page.set(this.w().title));
    // Another sign-in starts with an empty window.
    effect(() => {
      this.session.token();
      untracked(() => {
        this.model.set(null);
        this.refused.set(null);
      });
    });
  }

  protected about(model: DroppedModel): string {
    return aboutModel(model, this.language.lang());
  }

  protected async take([file]: File[]): Promise<void> {
    if (!file || this.busy()) return;
    this.busy.set(true);
    this.refused.set(null);
    this.model.set(null);
    this.asked.set(false);
    try {
      const data = toBase64(await file.arrayBuffer());
      const answer = (await this.session.request('prints/drop', {
        method: 'POST',
        body: JSON.stringify({ name: file.name, data }),
      })) as { about: DroppedModel; check: ModelCheck; stl: string };
      this.count.set(1);
      this.unchosen.set(false);
      this.model.set({
        about: answer.about,
        check: answer.check,
        stl: Uint8Array.from(atob(answer.stl), (c) => c.charCodeAt(0)).buffer,
      });
      void this.look();
    } catch (e) {
      const code = e instanceof RequestError ? e.code : undefined;
      this.refused.set(code && code in MODEL_REFUSALS ? (code as ModelRefusal) : 'failed');
    } finally {
      this.busy.set(false);
    }
  }

  private looked = 0;
  /** The printer may be asked only every few minutes; the print reads its spools again before it slices. */
  private async look(): Promise<void> {
    if (this.choices()?.printer === 'read' && Date.now() - this.looked < 5 * 60_000) return;
    this.looked = Date.now();
    this.choices.set(null);
    const nothing: PrintChoices = { printer: 'unread', materials: [], spools: [] };
    this.choices.set((await this.session.request('prints/choices').catch(() => nothing)) as PrintChoices);
  }

  protected print(model: DroppedModel): void {
    const from = this.chosen() === '' ? undefined : this.offered()[Number(this.chosen())];
    const count = this.count();
    if (this.chat.pending()) return;
    this.unchosen.set(!from);
    if (!from) return;
    if (count === null || !Number.isInteger(count) || count < 1 || count > MAX_COPIES) {
      this.wrong.set(true);
      return;
    }
    this.asked.set(true);
    void this.chat.send(printPhrase(model.file, count, from, this.language.lang())).then(() => this.feed.refresh());
  }
}
