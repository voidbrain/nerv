import { Component, computed, DestroyRef, effect, ElementRef, inject, input, signal, viewChild } from '@angular/core';
import { basesMap, contours, heartbeats, mapLabel, projection, type MapModel } from '../../src/bases-map.ts';

/** A packet's travel time along a route, then its ring fades. */
const TRAVEL_MS = 1400;
const RING_MS = 900;

/**
 * F-130-T32: the Kaji line's topology map on /full, as the old dashboard's (dashboard.js drawMap and drawTelegram):
 * contour terrain, each base a square placed from its ID (larger for the main one, ringed for this one) with pulse waves
 * in its state colour, dashed routes to the main base that move while both ends are up, quieter mesh lines between peers
 * in their reported state, Midori with its route lines, and a packet on each heard heartbeat. Reduced motion or a hidden
 * page draws it still. The model is src/bases-map.ts; every colour is a theme token.
 */
@Component({
  selector: 'nerv-bases-map',
  host: {
    '[attr.data-animating]': 'moving()',
    '[attr.data-packets]': 'heard()',
    '[attr.data-links]': 'linkList()',
    '[attr.data-midori]': 'model().midori.status',
  },
  template: `<canvas #canvas role="img" data-testid="ba-map" [attr.aria-label]="label()"></canvas>`,
  styles: `
    :host {
      display: block;
      min-width: 0;
      margin-bottom: 8px;
    }
    canvas {
      display: block;
      width: 100%;
      height: 250px;
      background: var(--sea);
    }
  `,
})
export class BasesMap {
  readonly body = input<unknown>(null);
  readonly language = input<'en' | 'it'>('en');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  protected readonly model = computed(() => basesMap(this.body(), Date.now()));
  protected readonly label = computed(() => mapLabel(this.model(), this.language()));
  protected readonly linkList = computed(() =>
    this.model()
      .links.map((l) => `${l.from}>${l.to}:${l.kind}${l.mesh ? ':' + l.mesh : ''}`)
      .join(' '),
  );
  private readonly reducedQuery = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly hidden = signal(document.hidden);
  private readonly reduced = signal(this.reducedQuery.matches);
  protected readonly moving = computed(() => !this.hidden() && !this.reduced());
  /** Heartbeats heard since the page opened. */
  protected readonly heard = signal(0);
  private readonly lastSeen = new Map<string, string>();
  private packets: { from: string; to: string; t0: number }[] = [];

  constructor() {
    const onVisibility = () => this.hidden.set(document.hidden);
    const onMotion = () => this.reduced.set(this.reducedQuery.matches);
    document.addEventListener('visibilitychange', onVisibility);
    this.reducedQuery.addEventListener('change', onMotion);
    effect(() => {
      const beats = heartbeats(this.body(), this.lastSeen);
      if (!beats.length) return;
      const now = performance.now();
      this.packets.push(...beats.map((b) => ({ ...b, t0: now })));
      this.heard.update((n) => n + beats.length);
    });
    effect((onCleanup) => {
      const canvas = this.canvas().nativeElement;
      const model = this.model();
      const map = this.layout(canvas, model);
      if (!this.moving()) {
        this.draw(canvas, model, map, 0, false);
        return;
      }
      let frame = 0,
        last = 0;
      const tick = (now: number) => {
        if (now - last > 33) {
          this.draw(canvas, model, map, now, true);
          last = now;
        }
        frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
      onCleanup(() => cancelAnimationFrame(frame));
    });
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      this.reducedQuery.removeEventListener('change', onMotion);
    });
  }

  /** Sizes the canvas to its box and lays out the terrain, the projection and the straight line of each link. */
  private layout(canvas: HTMLCanvasElement, model: MapModel) {
    const w = Math.max(120, canvas.clientWidth),
      h = Math.max(100, canvas.clientHeight),
      dpr = devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const proj = projection(model.bases, w, h);
    const at = new Map(model.bases.map((b) => [b.id, proj(b.lon, b.lat)]));
    const terrain = contours(w, h).map((segs) => {
      const p = new Path2D();
      for (let i = 0; i < segs.length; i += 4) {
        p.moveTo(segs[i]!, segs[i + 1]!);
        p.lineTo(segs[i + 2]!, segs[i + 3]!);
      }
      return p;
    });
    return { w, h, dpr, at, terrain };
  }

  private draw(
    canvas: HTMLCanvasElement,
    model: MapModel,
    map: ReturnType<BasesMap['layout']>,
    now: number,
    moving: boolean,
  ): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const css = getComputedStyle(canvas);
    const token = (n: string) => css.getPropertyValue(n).trim();
    const { w, h, at, terrain } = map;
    const stateColour = (s: string) => token(s === 'online' ? '--ok' : s === 'standby' ? '--warn' : '--muted');
    ctx.setTransform(map.dpr, 0, 0, map.dpr, 0, 0);
    ctx.fillStyle = token('--land');
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = token('--topo');
    // every fourth contour is an index line, drawn heavier, as on a printed topographic sheet
    terrain.forEach((p, i) => {
      const index = i % 4 === 3;
      ctx.lineWidth = index ? 1.3 : 0.7;
      ctx.globalAlpha = index ? 1 : 0.75;
      ctx.stroke(p);
    });
    ctx.globalAlpha = 1;
    const waves = (x: number, y: number, col: string, period: number, offset: number) => {
      const ph = ((now + offset) % period) / period,
        r = 4 + ph * 30;
      const g = ctx.createRadialGradient(x, y, Math.max(0, r - 7), x, y, r + 7);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(0.5, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.strokeStyle = g;
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = 1 - ph;
      terrain.forEach((p) => ctx.stroke(p));
      const glow = ctx.createRadialGradient(x, y, 0, x, y, 14);
      glow.addColorStop(0, col);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.35;
      ctx.strokeStyle = glow;
      ctx.lineWidth = 1;
      terrain.forEach((p) => ctx.stroke(p));
      ctx.globalAlpha = 1;
    };
    // pulse waves through the contour lines, coloured by base state; offline bases and a still map stay static
    if (moving)
      model.bases.forEach((b, i) => {
        if (b.status === 'offline') return;
        const [x, y] = at.get(b.id)!;
        waves(x, y, stateColour(b.status), b.status === 'online' ? 2600 : 4200, i * 700);
      });
    const status = new Map(model.bases.map((b) => [b.id, b.status]));
    // Kaji line: dashed routes to the main base, green and moving while both ends are up; mesh lines in their state.
    for (const l of model.links) {
      const [ax, ay] = at.get(l.from)!,
        [bx, by] = at.get(l.to)!;
      const sa = status.get(l.from),
        sb = status.get(l.to);
      const up = sa !== 'offline' && sb !== 'offline' && (sa === 'online' || sb === 'online');
      if (l.kind === 'mesh') {
        ctx.setLineDash([1.5, 4]);
        ctx.lineDashOffset = 0;
        ctx.strokeStyle = token(l.mesh === 'ok' ? '--ok' : l.mesh === 'warn' ? '--warn' : '--muted');
        ctx.globalAlpha = l.mesh === 'ok' ? 0.7 : l.mesh === 'warn' ? 0.85 : up ? 0.45 : 0.2;
        ctx.lineWidth = 0.8;
      } else {
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = up && moving ? -(now / 60) % 8 : 0;
        ctx.strokeStyle = token(up ? '--ok' : '--muted');
        ctx.globalAlpha = up ? 0.85 : 0.4;
        ctx.lineWidth = 1.1;
      }
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    // heartbeats travelling the routes (never a mesh line)
    this.packets = this.packets.filter((p) => now === 0 || now - p.t0 < TRAVEL_MS + RING_MS);
    if (moving)
      for (const p of this.packets) {
        const route = model.links.find(
          (l) => l.kind === 'route' && ((l.from === p.from && l.to === p.to) || (l.from === p.to && l.to === p.from)),
        );
        if (!route) continue;
        const [fx, fy] = at.get(p.from)!,
          [tx, ty] = at.get(p.to)!;
        const t = Math.max(0, Math.min(1, (now - p.t0) / TRAVEL_MS));
        const x = fx + (tx - fx) * t,
          y = fy + (ty - fy) * t;
        ctx.fillStyle = token('--info');
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
        ctx.fill();
        if (t >= 1) {
          const k = Math.max(0, Math.min(1, (now - p.t0 - TRAVEL_MS) / RING_MS));
          ctx.strokeStyle = ctx.fillStyle;
          ctx.globalAlpha = 1 - k;
          ctx.beginPath();
          ctx.arc(x, y, 4 + k * 18, 0, Math.PI * 2);
          ctx.stroke();
          ctx.globalAlpha = 1;
        }
      }
    // base markers: squares, the main one larger, this base ringed; labels about 12 px whatever the panel's width
    const z = Math.max(1, w / (canvas.clientWidth || w));
    const face = token('--font') || 'monospace';
    for (const b of model.bases) {
      const [x, y] = at.get(b.id)!;
      const col = stateColour(b.status),
        s = (b.main ? 11 : 7) * z;
      ctx.fillStyle = col;
      ctx.strokeStyle = token('--panel');
      ctx.lineWidth = z;
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
      ctx.strokeRect(x - s / 2, y - s / 2, s, s);
      if (b.self) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5 * z;
        ctx.beginPath();
        ctx.arc(x, y, (b.main ? 10 : 9) * z, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.font = Math.round(12 * z) + 'px ' + face;
      ctx.fillStyle = col;
      const tw = ctx.measureText(b.name).width;
      ctx.fillText(b.name, x + tw + 12 * z > w ? x - tw - 8 * z : x + 8 * z, y - 6 * z);
    }
    // Midori (B-095): a round channel at the right edge, --info while responding, --warn failed, --muted otherwise
    const mx = w - 36,
      my = h * 0.65;
    const ms = model.midori.status;
    const col = token(ms === 'responding' ? '--info' : ms === 'failed' ? '--warn' : '--muted');
    if (ms === 'responding' && moving) waves(mx, my, col, 2600, 0);
    ctx.lineWidth = 1.1;
    ctx.globalAlpha = ms === 'responding' ? 0.85 : 0.4;
    ctx.setLineDash([4, 4]);
    ctx.lineDashOffset = ms === 'responding' && moving ? Math.sin(now / 650) * 8 : 0;
    ctx.strokeStyle = col;
    for (const id of model.midori.origins) {
      const p = at.get(id);
      if (!p) continue;
      ctx.beginPath();
      ctx.moveTo(p[0], p[1]);
      ctx.lineTo(mx, my);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
    ctx.globalAlpha = 1;
    ctx.fillStyle = token('--panel');
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(mx, my, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.font = '11px ' + face;
    ctx.textAlign = 'center';
    ctx.fillStyle = col;
    ctx.fillText('Midori', mx, my - 12);
    ctx.textAlign = 'start';
  }
}
