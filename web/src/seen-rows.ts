/**
 * B-597: tells which rows the owner has seen: at least half on screen for one second without a break, in a visible page.
 * A row that a list above pushes away, or that stands in a hidden tab, is not seen; the second starts again when it is
 * back. A row is an element with `data-inbox-id`; `seen` may name the same row more than once.
 */
export class SeenRows {
  private readonly onScreen = new Set<string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly observer?: IntersectionObserver;
  private readonly seen: (id: string) => void;
  private readonly visibility = () => {
    this.clear();
    for (const id of this.onScreen) this.start(id);
  };

  constructor(seen: (id: string) => void) {
    this.seen = seen;
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset['inboxId']!;
          clearTimeout(this.timers.get(id));
          if (entry.isIntersecting) {
            this.onScreen.add(id);
            this.start(id);
          } else this.onScreen.delete(id);
        }
      },
      { threshold: 0.5 },
    );
    document.addEventListener('visibilitychange', this.visibility);
  }

  /** Watches these rows in place of the ones before. */
  watch(rows: Iterable<HTMLElement>): void {
    this.stop();
    for (const row of rows) this.observer?.observe(row);
  }

  destroy(): void {
    this.stop();
    document.removeEventListener('visibilitychange', this.visibility);
  }

  private stop(): void {
    this.observer?.disconnect();
    this.onScreen.clear();
    this.clear();
  }

  private clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private start(id: string): void {
    if (document.visibilityState !== 'visible') return;
    this.timers.set(
      id,
      setTimeout(() => this.seen(id), 1000),
    );
  }
}
