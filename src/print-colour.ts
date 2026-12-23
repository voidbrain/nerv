/**
 * B-497-T05: the colour of a print on the owner's card. A drone's colour is free text in FPVBuddy, so only one known
 * colour word, in English or Italian, is taken; NERV names it in its own words and never compares it with the spool.
 */
const COLOURS: Record<string, { it: string; words: string }> = {
  black: { it: 'nero', words: 'nero nera neri nere' },
  white: { it: 'bianco', words: 'bianco bianca bianchi bianche' },
  grey: { it: 'grigio', words: 'gray grigio grigia grigi grigie' },
  silver: { it: 'argento', words: 'argento' },
  red: { it: 'rosso', words: 'rosso rossa rossi rosse' },
  orange: { it: 'arancione', words: 'arancione arancioni arancio' },
  yellow: { it: 'giallo', words: 'giallo gialla gialli gialle' },
  green: { it: 'verde', words: 'verde verdi' },
  blue: { it: 'blu', words: 'blu' },
  'light blue': { it: 'azzurro', words: 'azzurro azzurra azzurri azzurre' },
  cyan: { it: 'ciano', words: 'ciano' },
  purple: { it: 'viola', words: 'violet viola' },
  pink: { it: 'rosa', words: 'rosa' },
  brown: { it: 'marrone', words: 'marrone marroni' },
  gold: { it: 'oro', words: 'oro' },
  beige: { it: 'beige', words: 'beige' },
  transparent: { it: 'trasparente', words: 'clear trasparente trasparenti' },
};
const BY_WORD = new Map(
  Object.entries(COLOURS).flatMap(([colour, { words }]) => [colour, ...words.split(' ')].map((w) => [w, colour])),
);

/** The English name of the one known colour a text is; undefined for anything else. */
export const knownColour = (colour: unknown): string | undefined =>
  typeof colour === 'string' ? BY_WORD.get(colour.trim().toLowerCase()) : undefined;

/** The line under a printer.start card, here or through kaji.run, that names the colour; null when it has none. */
export function startColourText(tool: string, args: Record<string, unknown>, language: 'en' | 'it'): string | null {
  const start = tool === 'kaji.run' && args.tool === 'printer.start' ? args.args : tool === 'printer.start' ? args : {};
  const colour = knownColour((start as { colour?: unknown } | undefined)?.colour);
  if (!colour) return null;
  return language === 'it'
    ? `Colore: ${COLOURS[colour]!.it} (richiesto, non controllato sulla bobina)`
    : `Colour: ${colour} (wanted, not checked against the spool)`;
}
