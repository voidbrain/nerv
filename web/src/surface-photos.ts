import { DestroyRef, effect, inject, signal, untracked, type Signal } from '@angular/core';
import { sameValue } from '../../src/dashboard-view.ts';
import { RequestError, Session } from './session.ts';

/** The only addresses read with the owner's sign-in, as Bricks' contract has them. */
const PHOTO = /^\/api\/photos\/[A-Za-z0-9-]+$/;
/** Shown until a photo is here: no image, so its words stand there, and the browser asks the service for nothing. */
export const NOT_YET = 'data:,';
/** Longer than a photo of 5 MB takes on a slow line; the next one waits for it. */
const LIMIT_MS = 60_000;

interface Photo {
  url: string;
  /** Asked for, or here; false once a read failed that may be tried again. */
  asked: boolean;
  stop: AbortController;
}

/**
 * B-468: an `<img>` cannot send the sign-in, so the page reads a recipe card's photos itself and gives bx-surface an
 * address of its own (`blob:`) for each. The surface keeps its /api/photos/<id>, which Bricks checks as ever.
 */
export class SurfacePhotos {
  readonly sources = signal<Readonly<Record<string, string>>>({}, { equal: sameValue });
  private readonly photos = new Map<string, Photo>();
  /** One read at a time: the browser has six requests for all NERV pages (B-641). */
  private turn: Promise<unknown> = Promise.resolve();
  private readonly read: (path: string, signal: AbortSignal) => Promise<Blob>;
  private readonly urls: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;

  constructor(read: SurfacePhotos['read'], urls: SurfacePhotos['urls'] = URL) {
    this.read = read;
    this.urls = urls;
  }

  /** The surfaces the page shows now: reads their photos, and lets go of those it shows no more. */
  show(surfaces: readonly unknown[]): void {
    const shown = new Set(surfaces.flatMap(photosOf));
    for (const [path, photo] of this.photos) {
      if (shown.has(path)) continue;
      photo.stop.abort();
      this.photos.delete(path);
      if (photo.url !== NOT_YET) this.urls.revokeObjectURL(photo.url);
    }
    for (const path of shown) {
      const photo = this.photos.get(path) ?? { url: NOT_YET, asked: false, stop: new AbortController() };
      this.photos.set(path, photo);
      if (photo.asked) continue;
      photo.asked = true;
      this.turn = this.turn.then(() => this.load(path, photo));
    }
    this.tell();
  }

  private async load(path: string, photo: Photo): Promise<void> {
    const { signal } = photo.stop;
    if (signal.aborted) return;
    try {
      const image = await this.read(path, AbortSignal.any([signal, AbortSignal.timeout(LIMIT_MS)]));
      if (signal.aborted) return;
      photo.url = this.urls.createObjectURL(image);
      this.tell();
    } catch (e) {
      photo.asked = e instanceof RequestError && [401, 403, 404].includes(e.status);
    }
  }

  private tell(): void {
    this.sources.set(Object.fromEntries([...this.photos].map(([path, { url }]) => [path, url])));
  }
}

function photosOf(surface: unknown): string[] {
  const card = surface as { component?: unknown; props?: { photos?: unknown } } | null | undefined;
  if (card?.component !== 'nerv-recipe-card' || !Array.isArray(card.props?.photos)) return [];
  return card.props.photos
    .map((p: { url?: unknown } | null) => p?.url)
    .filter((url): url is string => typeof url === 'string' && PHOTO.test(url));
}

/** The photos of what `shown` returns, for [photoSources], as long as the component that asks is on the page. */
export function surfacePhotos(shown: () => readonly unknown[]): Signal<Readonly<Record<string, string>>> {
  const session = inject(Session);
  const photos = new SurfacePhotos((path, signal) => session.photo(path, signal));
  effect(() => {
    const surfaces = shown();
    untracked(() => photos.show(surfaces));
  });
  inject(DestroyRef).onDestroy(() => photos.show([]));
  return photos.sources;
}
