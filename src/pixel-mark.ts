/**
 * The pixel marks of the old page's crew and EVA units (dashboard.js ASSETS, GLYPHS and placeholder()), as SVG paths:
 * a mirrored pattern of the mark's own with its letter or digit over it. Shared by the EVA cages (F-130-T31) and the
 * Sephirot (F-130-T07); web/src/pixel-mark.ts draws them. Plain TypeScript, no framework.
 */

/** Letters and digits, five rows of three cells. */
const GLYPHS = {
  A: '010101111101101',
  G: '011100101101011',
  M: '101111111101101',
  N: '110101101101101',
  P: '110101110100100',
  R: '110101110101101',
  Y: '101101010010010',
  '0': '111101101101111',
  '1': '010110010010111',
  '2': '111001111100111',
  '3': '111001111001111',
} as const;

/** Whose marks there are. The crew's colours are the old page's, part of the picture and no theme's. */
const MARKS = {
  aoba: { glyph: 'A', colour: '#8be04e' },
  naoko: { glyph: 'N', colour: '#b38cff' },
  gendo: { glyph: 'G', colour: '#ff6600' },
  misato: { glyph: 'M', colour: '#e0457b' },
  magi: { glyph: 'M', colour: '#ff6600' },
  maya: { glyph: 'Y', colour: '#4ec9f2' },
  you: { glyph: 'Y', colour: '#ffffff' },
  penpen: { glyph: 'P', colour: '#9ad0ff' },
  ritsuko: { glyph: 'R', colour: '#f2c14e' },
  'eva-00': { glyph: '0', colour: 'var(--eva00)' },
  'eva-01': { glyph: '1', colour: 'var(--eva01)' },
  'eva-02': { glyph: '2', colour: 'var(--eva02)' },
  'eva-03': { glyph: '3', colour: 'var(--eva03)' },
} as const;
export type MarkKey = keyof typeof MARKS;

/** B-405-T03: the mark of who speaks in the trace; Maya's for anyone without one, as on the old page. */
export function markOf(who: string): MarkKey {
  return Object.hasOwn(MARKS, who) ? (who as MarkKey) : 'maya';
}

export interface PixelMark {
  width: number;
  height: number;
  /** SVG paths on that grid; the pattern is drawn at 28% of the colour. */
  pattern: string;
  glyph: string;
  colour: string;
  /** Where the owner may put a picture that takes the mark's place (public/dashboard/assets/README.md). */
  picture: string;
}

const cell = (x: number, y: number, size = 1) => `M${x} ${y}h${size}v${size}h-${size}z`;

/** The mark of a unit (24 by 16) or of one of the crew (16 by 16), cell for cell the old page's. */
export function pixelMark(key: MarkKey): PixelMark {
  const unit = key.startsWith('eva-');
  const width = unit ? 24 : 16,
    height = 16;
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  let pattern = '';
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width / 2; x++) {
      h = (h * 1103515245 + 12345) >>> 0;
      if ((h >> 16) & 1) pattern += cell(x, y) + cell(width - 1 - x, y);
    }
  const glyph = [...GLYPHS[MARKS[key].glyph]]
    .map((on, i) => (on === '1' ? cell(width / 2 - 3 + (i % 3) * 2, 3 + Math.floor(i / 3) * 2, 2) : ''))
    .join('');
  const picture = `dashboard/assets/${unit ? 'eva' : 'avatars'}/${key}.png`;
  return { width, height, pattern, glyph, colour: MARKS[key].colour, picture };
}
