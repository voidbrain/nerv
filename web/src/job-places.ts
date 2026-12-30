import { Component, DestroyRef, computed, effect, inject, input, signal, untracked, type Signal } from '@angular/core';
import { BxDialog } from '@voidbrain/bricks/components';
import type { ResolvedFailurePlaces } from '../../src/failure-links.ts';
import { candidatePaths, type FailureLinkTarget } from '../../src/failure-places.ts';
import { FileWindow } from './file-window.ts';
import type { JobChangesPick } from './job-changes.ts';
import { Language } from './language.ts';
import type { FailurePlaceOpen } from './linked-text.ts';
import { Session } from './session.ts';
import { TerminalOpener } from './terminal-opener.ts';

/** What the places need of the panel that shows the job. */
interface ShownJob {
  jobId: Signal<string>;
  head: Signal<string>;
  ended: Signal<boolean>;
  /** The words that may name a file; none while the panel is closed. */
  texts: Signal<readonly string[]>;
  showChanges: () => void;
}

/** F-216-T15: the files that a job's words name, as links into its code. Made while a component is constructed. */
export class JobPlaces {
  readonly places = signal<Readonly<Record<string, FailureLinkTarget>>>({});
  readonly pick = signal<JobChangesPick | null>(null);
  readonly viewed = signal<{ place: string; path: string; line: number; heading: string } | null>(null);
  private readonly job: ShownJob;
  private readonly opener = inject(TerminalOpener);
  private readonly session = inject(Session);
  private readonly t = inject(Language).t;
  private seq = 0;
  private key = '';
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(job: ShownJob) {
    this.job = job;
    const candidates = computed(() => candidatePaths(job.texts()));
    effect(() => {
      const paths = candidates();
      const ended = job.ended();
      const key = [job.jobId(), job.head(), ended, this.opener.folders().size > 0, ...paths].join('\0');
      untracked(() => {
        if (!paths.length) {
          this.key = '';
          this.places.set({});
          return;
        }
        if (key === this.key) return;
        this.key = key;
        clearTimeout(this.timer);
        const run = () => void this.resolve(job.jobId(), paths, key);
        if (ended) run();
        else this.timer = setTimeout(run, 80);
      });
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
  }

  /** Another job, or none: nothing of the last one stays. */
  clear(): void {
    clearTimeout(this.timer);
    this.key = '';
    this.places.set({});
    this.viewed.set(null);
  }

  /** Opens a place in Changes, on the modified side, or in the read-only file viewer. */
  show({ place, target }: FailurePlaceOpen): void {
    if (target.kind === 'changes') {
      this.job.showChanges();
      this.pick.set({
        index: target.fileIndex,
        path: target.path,
        view: 'modified',
        line: place.line,
        seq: ++this.seq,
      });
      return;
    }
    if (this.opener.mounted()) {
      this.opener.file.set({ place: target.place, path: target.path, line: place.line });
      return;
    }
    const t = this.t();
    const at = (place.column !== undefined ? t.fpLineCol : t.fpLine)
      .replace('{line}', String(place.line))
      .replace('{col}', String(place.column ?? ''));
    this.viewed.set({ place: target.place, path: target.path, line: place.line, heading: `${target.path} · ${at}` });
  }

  private async resolve(jobId: string, paths: readonly string[], key: string): Promise<void> {
    try {
      const res = (await this.session.request(`coding/jobs/${encodeURIComponent(jobId)}/places`, {
        method: 'POST',
        body: JSON.stringify({ paths }),
      })) as ResolvedFailurePlaces;
      if (this.key === key) this.places.set(res.places);
    } catch {
      // Unresolved places stay plain text; never leave a dead link.
    }
  }
}

/** The file of a place that the job did not change, read-only. */
@Component({
  selector: 'nerv-place-viewer',
  imports: [BxDialog, FileWindow],
  template: `
    @if (links().viewed(); as file) {
      <bx-dialog [open]="true" [heading]="file.heading" data-testid="fp-viewer" (closed)="links().viewed.set(null)">
        <div class="viewer-frame">
          <nerv-file-window [place]="file.place" [path]="file.path" [line]="file.line" />
        </div>
      </bx-dialog>
    }
  `,
  styles: `
    .viewer-frame {
      height: min(70dvh, 520px);
      display: flex;
      flex-direction: column;
      min-width: 0;
    }
  `,
})
export class PlaceViewer {
  readonly links = input.required<JobPlaces>();
}
