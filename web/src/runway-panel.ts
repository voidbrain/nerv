import { repoMark, titleLabel, type RepoName } from '../../src/workshop-cards.ts';
import { Component, computed, inject, input, output, signal } from '@angular/core';
import type { WorkGraphNode } from '../../src/live-index.ts';
import type { LiveIndexRunwayView, StepBlock } from '../../src/workshop-runway.ts';
import { BxDisclosure } from '@voidbrain/bricks/components';
import { Language } from './language.ts';
import { sectionOpen, setSectionOpen } from './side-sections.ts';

type Texts = ReturnType<Language['t']>;

/** A block in words: what it is, then what the page calls it (its id unless given). */
export function blockText(t: Texts, b: StepBlock, name = b.id): string {
  const word = {
    owner: t.wgBlockOwner,
    unknown: t.wgBlockUnknown,
    unavailable: t.wgBlockUnavailable,
    cycle: t.wgBlockCycle,
    'record-blocked': t.wgBlockRecord,
  }[b.kind];
  return `${word} ${name}`;
}

/**
 * F-164-T31: the Workshop's runway panel, in place of the old page's Agent runway, Blocked, Nothing to do and Source
 * problems sections. Per project the agent hours that can run before work reaches a block (at least, when some steps
 * are not estimated), the blocks the rest reaches (a block that is a step opens it), the owner hours that unblock them,
 * the projects with nothing to do and why, and the source problems. Data only from the live index
 * (coordinator:F-033-T08); the card owns the step panel.
 */
@Component({
  selector: 'nerv-runway-panel',
  imports: [BxDisclosure],
  template: `
    <section class="runway" data-testid="wg-runway" [attr.aria-label]="t().wgRunway">
      <div data-testid="wg-sec-runway">
      <bx-disclosure [summary]="t().wgRunway" [open]="runwayOpen()" (openChange)="setRunwayOpen($event)">
      <p class="what">{{ t().wgRunwayWhat }}</p>
      @switch (view()?.state) {
        @case (undefined) {
          <p class="meta">{{ t().wgLoading }}</p>
        }
        @case ('not-set-up') {
          <p class="meta">{{ t().liNotSetUp }}</p>
          <pre><code>{{ commands() }}</code></pre>
        }
        @case ('failed') {
          <p class="warn">{{ t().liFailed }} {{ reason() }}</p>
        }
      }
      @if (ready(); as r) {
        <ul class="list">
          @for (w of r.runway; track w.repo) {
            <li>
              <span class="repo">{{ projectName(w.repo) }}</span>
              <span class="hours">{{ (w.atLeast ? t().wgAtLeast + ' ' : '') + w.agentHours + ' h' }}</span>
              @if (w.unestimated.length) {
                <span class="meta">{{ t().wgUnestimated.replace('{n}', '' + w.unestimated.length) }}</span>
              }
              @if (w.blocks.length) {
                <span class="meta">{{ t().wgThenWaits }}</span>
                <ul class="blocks">
                  @for (b of w.blocks; track b.kind + b.id) {
                    <li>
                      @if (steps().has(b.id)) {
                        <button type="button" class="block" data-testid="wg-runway-block" (click)="open.emit(b.id)">
                          {{ blockText(b) }}
                        </button>
                      } @else {
                        {{ blockText(b) }}
                      }
                    </li>
                  }
                </ul>
              }
              @if (w.unblockOwnerHours > 0) {
                <span class="meta">{{ t().wgUnblockHours.replace('{h}', '' + w.unblockOwnerHours) }}</span>
              }
            </li>
          }
        </ul>
        @if (r.nothingToDo.length) {
          <h3 class="head">{{ t().wgNothingToDo }}</h3>
          <ul class="list">
            @for (n of r.nothingToDo; track n.repo) {
              <li>
                <span class="repo">{{ projectName(n.repo) }}</span> <span class="meta">{{ n.why }}</span>
              </li>
            }
          </ul>
        }
      }
      @if (problems().length) {
        <h3 class="head">{{ t().wgSourceProblems }}</h3>
        <ul class="list">
          @for (p of problems(); track $index) {
            <li class="warn"><span class="repo">{{ projectName(p.repo) }}</span> {{ p.message }}</li>
          }
        </ul>
      }
      </bx-disclosure>
      </div>
    </section>
  `,
  styles: `
    :host {
      display: block;
      min-width: 0;
    }
    bx-disclosure {
      --bx-disclosure-indent: 0;
    }
    .what {
      margin: 0 0 4px;
      color: var(--muted);
      font-size: 0.85rem;
    }
    .runway {
      display: grid;
      gap: 6px;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .head {
      margin: 0;
      font-size: 0.8rem;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: grid;
      gap: 4px;
    }
    .list > li {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 2px 8px;
      padding: 4px 6px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--panel2);
      min-width: 0;
    }
    .blocks {
      flex-basis: 100%;
    }
    .repo,
    .hours {
      font-weight: 600;
      color: var(--text);
    }
    .meta {
      color: var(--muted);
      font-size: 0.85rem;
    }
    .block {
      font: inherit;
      font-size: 0.85rem;
      text-align: start;
      color: var(--text);
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 4px;
      padding: 2px 6px;
      min-block-size: 24px;
      cursor: pointer;
      overflow-wrap: anywhere;
    }
    .block:hover,
    .block:focus-visible {
      border-color: var(--accent);
    }
    .warn {
      color: var(--warn);
      font-size: 0.85rem;
    }
    pre {
      margin: 0;
      white-space: pre-wrap;
    }
  `,
})
export class RunwayPanel {
  readonly view = input<LiveIndexRunwayView | null>(null);
  /** F-168-T01: the projects' display names (the work graph's repos). */
  readonly repos = input<readonly RepoName[]>([]);
  protected projectName(id: string): string {
    return repoMark(this.repos(), id).name;
  }
  readonly nodes = input<readonly WorkGraphNode[]>([]);
  /** The work_graph answer's source problems, then the repositories the runway could not read. */
  readonly sourceProblems = input<readonly { repo: string; message: string }[]>([]);
  readonly open = output<string>();
  /** F-164-T69: the runway folds, folded by default; the choice is kept on this device. */
  protected readonly runwayOpen = signal(sectionOpen('runway'));
  protected setRunwayOpen(open: boolean): void {
    this.runwayOpen.set(open);
    setSectionOpen('runway', open);
  }

  protected readonly t = inject(Language).t;
  protected readonly steps = computed(() => new Map(this.nodes().map((n) => [n.id, n])));
  protected readonly problems = computed(() => {
    const v = this.view();
    return [
      ...this.sourceProblems(),
      ...(v?.state === 'ready' ? v.unknown.map((u) => ({ repo: u.repo, message: u.reason })) : []),
    ];
  });
  protected ready(): Extract<LiveIndexRunwayView, { state: 'ready' }> | null {
    const v = this.view();
    return v?.state === 'ready' ? v : null;
  }
  protected commands(): string {
    const v = this.view();
    return v?.state === 'not-set-up' ? v.commands.join('\n') : '';
  }
  protected reason(): string {
    const v = this.view();
    return v?.state === 'failed' ? v.reason : '';
  }
  /** B-650: a step by its project and title; a record or a step the graph does not hold by its reference. */
  protected blockText(b: StepBlock): string {
    return blockText(this.t(), b, titleLabel(this.repos(), b.id, this.steps().get(b.id)?.title));
  }
}
