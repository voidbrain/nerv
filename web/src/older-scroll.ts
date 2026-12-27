import { afterNextRender, type Injector } from '@angular/core';

/**
 * F-250-T03: after Older messages the log shows what came: the last of the loaded lines at its lower edge, so the owner
 * reads on upwards. The loaded lines are not read aloud one by one. When nothing older is left the button goes, and the
 * focus it had goes to the log.
 */
export async function showOlder(host: HTMLElement, injector: Injector, load: () => Promise<void>): Promise<void> {
  const log = host.querySelector<HTMLElement>('bx-message-log');
  const first = log?.querySelector('bx-message');
  const button = document.activeElement;
  log?.setAttribute('aria-live', 'off');
  await load();
  // Once the page has drawn them: in that same render the log moves to its end, if the reader was there.
  await new Promise<void>((done) => afterNextRender({ read: () => done() }, { injector }));
  if (!log) return;
  if (first?.previousElementSibling) {
    log.scrollTop += first.getBoundingClientRect().top - log.getBoundingClientRect().bottom;
    // Told at once: until the browser says it scrolled, a line that comes meanwhile would send the log back to its end.
    log.dispatchEvent(new Event('scroll'));
  }
  if (button && !button.isConnected) log.focus({ preventScroll: true });
  log.setAttribute('aria-live', 'polite');
}
