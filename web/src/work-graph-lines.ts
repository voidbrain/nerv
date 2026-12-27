import type { LineageRole, PlacedEdge, Seen } from './work-graph-layout.ts';

/** Draws the Workshop's lines on the canvas that covers `seen`, under the cards. `roles`: each line's part in the highlight. */
export function drawLines(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  edges: readonly PlacedEdge[],
  roles: readonly (LineageRole | 'order' | null)[] | null,
  seen: Seen,
  ratio: number,
  list: boolean,
): void {
  const css = getComputedStyle(canvas);
  const colour = {
    // B-397: the List's lines run beside the rows' borders; in the border colour they read as more borders.
    plain: css.getPropertyValue(list ? '--muted' : '--border').trim(),
    critical: css.getPropertyValue('--accent').trim(),
    flow: css.getPropertyValue('--muted').trim(),
    waits: css.getPropertyValue('--info').trim(),
  };
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(ratio, 0, 0, ratio, -seen.x * ratio, -seen.y * ratio);
  edges.forEach((e, i) => {
    // F-164-T19: while a step is focused, what it needs is solid, what waits on it dotted, the rest faint.
    const role = roles?.[i];
    ctx.globalAlpha = roles && !role ? 0.2 : 1;
    ctx.strokeStyle = ctx.fillStyle =
      role === 'needs' || role === 'same'
        ? colour.critical
        : role === 'waits'
          ? colour.waits
          : e.critical
            ? colour.critical
            : e.kind === 'flow'
              ? colour.flow
              : colour.plain;
    ctx.lineWidth = role === 'needs' || role === 'waits' || role === 'same' || e.critical ? 3 : 1.5;
    ctx.setLineDash(role === 'waits' ? [2, 4] : e.kind === 'flow' ? [6, 4] : e.bridged ? [3, 3] : []);
    ctx.stroke(new Path2D(e.path));
    ctx.setLineDash([]);
    const { x, y, dx, dy } = e.tip;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x - dx * 7 - dy * 4, y - dy * 7 + dx * 4);
    ctx.lineTo(x - dx * 7 + dy * 4, y - dy * 7 - dx * 4);
    ctx.fill();
  });
  ctx.globalAlpha = 1;
}
