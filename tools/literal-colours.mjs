// F-173-T16: styles use tokens only. A literal colour (#hex, rgb(), hsl() and the other colour functions) in a style, a
// template or a component fails outside the files that define the tokens (conventions.tokenFiles). Today's files are
// listed in conventions.literalColours; the list only gets shorter: a listed file without a literal colour fails too.
// Run by check-conventions.mjs, which gives it the files.
const FUNCTIONS = String.raw`\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(`;
const HEX = String.raw`#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b`;
// in a style file any #hex; in a template or a script only one after a colon, quote, comma or bracket (not #ref or #id)
const STYLE = new RegExp(`(?<![\\w&-])${HEX}|${FUNCTIONS}`, 'g');
const CODE = new RegExp(`(?<=[:'"(,]\\s*)${HEX}|${FUNCTIONS}`, 'g');

/** The problems of `files` ([path from the root, text]) under the `conventions` of .harness.json. */
export function literalColours(files, conventions) {
  const problems = [];
  const list = (key) => {
    const value = conventions?.[key] ?? [];
    if (Array.isArray(value) && value.every((f) => typeof f === 'string' && f)) return value;
    problems.push(`conventions.${key} in .harness.json must list files: ${JSON.stringify(value)}`);
    return [];
  };
  const tokens = list('tokenFiles');
  const known = list('literalColours');
  const holding = new Set();
  for (const [path, text] of files) {
    if (tokens.includes(path)) continue;
    const pattern = /\.s?css$/.test(path) ? STYLE : CODE;
    const style = pattern === STYLE;
    // in a style `* { … }` is a selector: its comments go first, their lines stay
    const read = style ? text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')) : text;
    read.split('\n').forEach((line, i) => {
      if ((style ? /^\s*\/\// : /^\s*(\/\/|\*(?!\s*[{,:.>[])|\/\*)/).test(line)) return;
      for (const [colour] of line.matchAll(pattern)) {
        holding.add(path);
        if (!known.includes(path))
          problems.push(`${path}:${i + 1}: literal colour ${colour}: use a token (var(--…))`);
      }
    });
  }
  for (const path of known)
    if (!holding.has(path))
      problems.push(
        `${path}: listed in conventions.literalColours but holds no literal colour: remove it from the list`,
      );
  return problems;
}
