/**
 * YAML block scalar secret detection and redaction (`password: |`, `password: >-`, etc.), plus shared line helpers.
 */

export const endOfLine = (text: string, from: number): number => {
  const at = text.indexOf('\n', from);
  return at < 0 ? text.length : at;
};

const YAML_BLOCK_HEADER = String.raw`(?:[!&][^\s]{0,60}[ \t]{1,20}){0,2}[|>](?:[+-]\d?|\d[+-]?)?(?:[ \t]+#[^\n]*)?`;
/** Lookahead keeping single-line secret patterns from consuming a YAML block scalar indicator (`|`, `>-`, etc.). */
export const NOT_YAML_BLOCK = String.raw`(?!${YAML_BLOCK_HEADER}(?:\r?\n|$))`;
/** A YAML block scalar: `key: |`, `"key": >-`, `- key: |2-`; whether it is a secret's, its key says. */
const YAML_BLOCK = new RegExp(
  String.raw`^([ \t]*)(-[ \t]+)?["']?([A-Za-z][\w.-]{0,99})["']?[ \t]{0,20}:[ \t]{0,20}${YAML_BLOCK_HEADER}\r?$`,
  'gm',
);
/** The last word of a secret's key, however it is written: `DB_PASSWORD`, `tls.password`, `authToken`, `PASSWORD_OLD`. */
const SECRET_WORD =
  /(?:^|_)(?:pass|pwd|passwords?|passwd|passphrase|secrets?|credentials?|(?:auth|access|api|refresh|bearer)?tokens?|(?:api|private|access|secret|signing|encryption)_?keys?)(?:_(?:old|new|prev|previous|current|backup|\d{1,3}))?$/;
function secretKey(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .replace(/[.-]/g, '_')
    .toLowerCase();
  return SECRET_WORD.test(words);
}
/** Whether this line opens a secret's block. */
export const opensSecretBlock = (line: string): boolean => [...line.matchAll(YAML_BLOCK)].some((m) => secretKey(m[3]!));

/** Value spans inside YAML block scalars (`password: |`, `password: >`); `open` collects blocks not yet closed. */
export function yamlBlockSpans(text: string, open?: { from: number; to: number }[]): [number, number][] {
  const spans: [number, number][] = [];
  let after = 0;
  for (const m of text.matchAll(YAML_BLOCK)) {
    if (m.index < after || !secretKey(m[3]!)) continue;
    const minIndent = m[1]!.length + (m[2]?.length ?? 0);
    let at = m.index + m[0].length;
    if (at >= text.length || text[at] !== '\n') {
      open?.push({ from: m.index, to: text.length });
      continue;
    }
    at++;
    let closed = false;
    while (at < text.length) {
      const end = endOfLine(text, at);
      const raw = text.slice(at, end);
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (!line.trim()) {
        at = end + 1;
        continue;
      }
      const lead = /^[ \t]*/.exec(line)![0].length;
      if (lead <= minIndent) {
        closed = true;
        break;
      }
      spans.push([at + lead, at + line.length]);
      at = end + 1;
    }
    after = at;
    if (!closed) open?.push({ from: m.index, to: text.length });
  }
  return spans;
}

export function hideYamlBlocks(text: string): string {
  let out = '';
  let done = 0;
  for (const [from, to] of yamlBlockSpans(text)) {
    if (from < done || from >= to) continue;
    out += `${text.slice(done, from)}[redacted]`;
    done = to;
  }
  return out + text.slice(done);
}
