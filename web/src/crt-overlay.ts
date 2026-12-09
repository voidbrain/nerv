import {
  Component,
  computed,
  DestroyRef,
  effect,
  ElementRef,
  inject,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { crtBandPass, crtMoving, crtNoiseCount } from '../../src/header-chrome.ts';
import { ThemeService } from './theme.ts';

/**
 * F-130-T12: the Eva theme's CRT overlay, moved from the old dashboard: scanlines and a dark rim, two bands that pass
 * now and then, sparse noise pixels and a rare flicker. Decorative only (hidden from screen readers, never takes a
 * pointer); with reduced motion, a hidden page or another theme nothing moves, and the scanlines stay still.
 */
@Component({
  selector: 'nerv-crt-overlay',
  host: { 'aria-hidden': 'true', '[class.on]': 'on()', '[class.light]': "theme.choice().mode === 'light'" },
  template: `
    @if (on()) {
      <canvas class="noise" #noise></canvas>
      <div class="band a" #band></div>
      <div class="band b" #band></div>
    }
  `,
  styles: `
    :host {
      display: none;
    }
    :host(.on) {
      display: block;
      position: fixed;
      inset: 0;
      pointer-events: none;
      z-index: 50;
      background: linear-gradient(rgba(0, 0, 0, 0) 50%, rgba(0, 0, 0, 0.22) 50%);
      background-size: 100% 4px;
      box-shadow: inset 0 0 70px 22px rgba(0, 0, 0, 0.85);
      animation: crt-flicker 31s steps(1, end) infinite;
    }
    :host(.on.light) {
      background: linear-gradient(rgba(0, 0, 0, 0) 50%, rgba(0, 0, 0, 0.08) 50%);
      background-size: 100% 4px;
      box-shadow: inset 0 0 70px 22px rgba(0, 0, 0, 0.3);
      animation: none;
    }
    .noise {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    .band {
      position: fixed;
      left: 0;
      right: 0;
      top: 0;
      transform: translateY(-3vh);
    }
    .band.a {
      height: 6px;
      background: linear-gradient(transparent, color-mix(in srgb, var(--bg) 30%, transparent), transparent);
    }
    .band.b {
      height: 3px;
      background: linear-gradient(transparent, color-mix(in srgb, var(--bg) 35%, transparent), transparent);
    }
    @keyframes crt-flicker {
      0%,
      100% {
        opacity: 1;
      }
      9% {
        opacity: 0.93;
      }
      9.45% {
        opacity: 1;
      }
      47% {
        opacity: 0.96;
      }
      47.35% {
        opacity: 1;
      }
      87% {
        opacity: 0.94;
      }
      87.4% {
        opacity: 1;
      }
    }
    @media (prefers-reduced-motion: reduce) {
      :host(.on) {
        animation: none;
      }
      .band,
      .noise {
        display: none;
      }
    }
  `,
})
export class CrtOverlay {
  protected readonly theme = inject(ThemeService);
  protected readonly on = computed(() => this.theme.crt() && this.theme.choice().theme === 'eva');
  private readonly noise = viewChild<ElementRef<HTMLCanvasElement>>('noise');
  private readonly bands = viewChildren<ElementRef<HTMLElement>>('band');
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly hidden = signal(document.hidden);
  private readonly reducedMotion = signal(this.reduced.matches);
  private readonly moving = computed(() =>
    crtMoving({ crt: this.on(), eva: true, reducedMotion: this.reducedMotion(), hidden: this.hidden() }),
  );

  constructor() {
    const onVisibility = () => this.hidden.set(document.hidden);
    const onMotion = () => this.reducedMotion.set(this.reduced.matches);
    document.addEventListener('visibilitychange', onVisibility);
    this.reduced.addEventListener('change', onMotion);
    effect((onCleanup) => {
      const bands = this.bands().map((b) => b.nativeElement);
      const canvas = this.noise()?.nativeElement;
      if (!this.moving() || !bands.length || !canvas) return;
      const stop = this.run(bands, canvas);
      onCleanup(stop);
    });
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      this.reduced.removeEventListener('change', onMotion);
    });
  }

  /** Starts the bands and the noise; returns what stops them. */
  private run(bands: HTMLElement[], canvas: HTMLCanvasElement): () => void {
    let live = true;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const animations: Animation[] = [];
    bands.forEach((band, index) => {
      const pass = () => {
        if (!live) return;
        const plan = crtBandPass(index);
        const animation = band.animate(plan.frames, { duration: plan.duration });
        animations.push(animation);
        animation.finished
          .then(() => {
            if (live) timers.push(setTimeout(pass, plan.wait));
          })
          .catch(() => undefined /* a stop cancels the decorative pass */);
      };
      timers.push(setTimeout(pass, index * 3600));
    });
    const context = canvas.getContext('2d');
    const draw = () => {
      if (!context) return;
      const width = innerWidth;
      const height = innerHeight;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.clearRect(0, 0, width, height);
      context.fillStyle = getComputedStyle(canvas).getPropertyValue('--text') || '#fff';
      for (let n = crtNoiseCount(width, height); n > 0; n--) {
        context.globalAlpha = 0.12 + Math.random() * 0.28;
        context.fillRect(Math.floor(Math.random() * width), Math.floor(Math.random() * height), 1, 1);
      }
      context.globalAlpha = 1;
    };
    const noise = setInterval(draw, 90);
    return () => {
      live = false;
      clearInterval(noise);
      timers.forEach(clearTimeout);
      animations.forEach((a) => a.cancel());
      context?.clearRect(0, 0, canvas.width, canvas.height);
    };
  }
}
