/**
 * Private key block detection and redaction (PEM, OpenSSH, PGP), used by coding job output, file, and diff redaction.
 */
import { endOfLine } from './yaml-secrets.ts';

const KEY_LINE = String.raw`-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----`;
const QUOTE = '\\\\*["\'`]';
const GAP = String.raw`(?:\s|\\+[nrt]){0,200}`;
/**
 * B-550-T02: a private key's first line. A quote or bracket right after it is code that names the line, not a key,
 * unless the key goes on as a list of lines ("-----BEGIN PRIVATE KEY-----", "MII…").
 */
const KEY_BEGIN = new RegExp(
  String.raw`${KEY_LINE}(?!\\*["'` + '`' + String.raw`)/\]](?!${GAP},${GAP}${QUOTE}(?:[A-Za-z0-9+/=]{16}|Proc-Type)))`,
  'g',
);
const KEY_FIRST = new RegExp(KEY_LINE);
const KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/;
const KEY_ENDS = new RegExp(KEY_END.source, 'g');
/** A first line up to where the text says which of the two it is. */
export const KEY_UNDECIDED = new RegExp(
  String.raw`${KEY_LINE}\\*(?:${QUOTE}${GAP}(?:,${GAP}(?:\\*|${QUOTE}[A-Za-z0-9+/=-]{0,15}))?)?`,
  'g',
);
export const KEY_MARKER = /-----(?:BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;

/** Where each private key's lines are: after its first line, up to its last line or, with none (`open`), the next first line. */
export function keyRegions(text: string): { begin: number; from: number; to: number; after: number; open: boolean }[] {
  const ends = [...text.matchAll(KEY_ENDS)];
  const begins = [...text.matchAll(KEY_BEGIN)];
  const regions: { begin: number; from: number; to: number; after: number; open: boolean }[] = [];
  let done = 0;
  let e = 0;
  for (const [i, m] of begins.entries()) {
    if (m.index < done) continue;
    const from = m.index + m[0].length;
    while (e < ends.length && ends[e]!.index < from) e++;
    const end = ends[e];
    const to = end ? end.index : (begins[i + 1]?.index ?? text.length);
    done = end ? end.index + end[0].length : to;
    regions.push({ begin: m.index, from, to, after: done, open: !end });
  }
  return regions;
}

/**
 * Hides a private key's lines between its first and last line: what reads like a key (keySpans), as for a file. On
 * one line all of it: that is a key written as a string.
 */
export function hideKeys(text: string): string {
  let out = '';
  let done = 0;
  for (const r of keyRegions(text)) {
    const spans: [number, number][] =
      !r.open && !text.slice(r.from, r.to).includes('\n') ? [[r.from, r.to]] : keySpans(text, r.from, r.to, r.open);
    for (const [from, to] of spans) {
      if (from < done || from >= to) continue;
      out += `${text.slice(done, from)}[redacted]`;
      done = to;
    }
  }
  return out + text.slice(done);
}

/** A line of a private key's body, alone or as a string in a list: base64 of a length no word has, or a key header. */
const KEY_BODY =
  /^\s*["'`]?(?:[A-Za-z0-9+/]{16,}={0,2}|[A-Za-z0-9+/]+={1,2}|(?:Proc-Type|DEK-Info):.*)(?:\\n)?["'`]?,?\s*$/;
/** A full line of one, whose key may have started before the text; a hash (hex) has no capitals beside small letters. */
export const KEY_FULL =
  /^\s*["'`]?(?=[a-z0-9+/]{0,75}[A-Z])(?=[A-Z0-9+/]{0,75}[a-z])[A-Za-z0-9+/]{60,76}(?:\\n)?["'`]?,?\s*$/;

/** What a comment, a list or a string puts before a key's line, between two lines in one, and after a line. */
const KEY_LEAD = /^(?:[\s"'`*#>|;([{+-]|\/[/*]|[bru]["'])+/;
const KEY_SPLIT = /(?:\\{1,8}[nrt]|<br ?\/?>|[\s,])+/;
const KEY_TAIL = /^(?:\\[nr]?|["'`)\]}>;+*/-])*$/;
/** Between a key's first line and its body: an empty line, or a header ("Version: …"). */
const KEY_ABOVE = /^\W*(?:[A-Za-z][A-Za-z-]*: .*)?$/;
/** The last line of a key, after a line of its body: as long as what is left of it. */
const KEY_REST = /^[\s"'`*#+>|]*[A-Za-z0-9+/]+(?:\\+[nr])*["'`]?[\s+,;\\]*$/;
/** A run too long for a word, whatever stands around it; a key's lines in one string are one run. */
const KEY_RUN = /(?:\\{1,8}[nr]|<br ?\/?>|[A-Za-z0-9+/]){40,}={0,2}/g;
/** Small letters, capitals and digits: a line of a key has all three, a path or a name of a program seldom. */
const mixed = (text: string): boolean => /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text);

const isLong = (text: string): boolean => text.length >= 40 && mixed(text);

/** What a line is made of when it holds nothing but a key's lines; `short`: it ends with a key's last line. */
function keyLine(line: string): { long: boolean; short: boolean; mixed: boolean } | undefined {
  const found = { long: false, short: false, mixed: false };
  // A command and what follows it are words apart too: only a key's whole lines stand beside each other.
  const words = line.split(/\s+/).filter((word) => /[A-Za-z0-9]/.test(word));
  if (words.slice(0, -1).some((word) => word.length < 60 && !word.endsWith(','))) return undefined;
  for (const token of line.split(KEY_SPLIT)) {
    if (!/[A-Za-z0-9]/.test(token)) continue;
    const bare = token.replace(KEY_LEAD, '');
    const [body] = /^=?[A-Za-z0-9+/]+={0,2}/.exec(bare) ?? [''];
    // After the last line only a checksum ("=AbCd").
    if (!body || !KEY_TAIL.test(bare.slice(body.length)) || (found.short && !body.startsWith('='))) return undefined;
    if (body.length < 16) found.short = true;
    else {
      found.long = true;
      found.mixed ||= mixed(body);
    }
  }
  return found.long || found.short ? found : undefined;
}

/** Whether nothing but what can be a key stands between its two lines, each on its own: a short one has no digit. */
function onlyKey(between: string): boolean {
  const [first, ...lines] = between.split('\n');
  return (
    !first!.trim() &&
    /[a-z]/.test(between) &&
    /[A-Z]/.test(between) &&
    lines.every((line) => !/[A-Za-z0-9]/.test(line) || keyLine(line))
  );
}

/**
 * What to hide after a private key's first line, up to `to`, or with no last line (`open`) up to where the lines stop
 * reading like a key. Only what reads like one: the markers can stand in a comment, and a job must not hide its code
 * with them. A word of 16 letters and more is hidden only beside a line of a key, or alone between the two
 * markers: there a real key counts for more than a word, and the owner sees how many lines are hidden.
 */
export function keySpans(
  text: string,
  from: number,
  to: number,
  open: boolean,
  stop?: { at: number },
): [number, number][] {
  const spans: [number, number][] = [];
  let run: [number, number][] = [];
  const alone = !open && onlyKey(text.slice(from, to));
  let isKey = alone;
  let before: 'long' | 'short' | undefined;
  /** What stood before a run in the line above: the key's last line has the same before it. */
  let lead: string | undefined;
  const flush = () => {
    if (isKey) spans.push(...run);
    run = [];
    isKey = alone;
    before = undefined;
  };
  for (let at = from; at < to;) {
    const end = Math.min(endOfLine(text, at), to);
    const line = text.slice(at, end);
    const key = keyLine(line);
    // B-565-T03: with no last line, a word of 8 or more with a digit, right after the first line, can be a short key.
    const bare = open && !!key?.short && !key.long && /\d/.test(line) && line.trim().length >= 8;
    if (key && (key.long || bare || before === 'long' || (before && /^\W*=/.test(line)))) {
      run.push([at, end]);
      isKey ||= key.mixed || bare;
      before = key.short ? 'short' : 'long';
      lead = undefined;
    } else {
      flush();
      const runs = [...line.matchAll(KEY_RUN)].filter((m) => m[0].split(KEY_SPLIT).some(isLong));
      const after = lead !== undefined && line.startsWith(lead) ? line.slice(lead.length) : '';
      const [rest] = /^[A-Za-z0-9+/]+={0,2}/.exec(after) ?? [''];
      const last = rest && KEY_TAIL.test(after.slice(rest.length).trim());
      if (open && at > from && !runs.length && !last && !KEY_ABOVE.test(line)) {
        if (stop) stop.at = at;
        break;
      }
      for (const m of runs) spans.push([at + m.index, at + m.index + m[0].length]);
      if (last && !runs.length) spans.push([at + lead!.length, at + lead!.length + rest.length]);
      lead = runs.length ? line.slice(0, runs[0]!.index) : undefined;
    }
    at = end + 1;
  }
  flush();
  return spans;
}

/** All private key spans in a text, both between BEGIN/END markers and standalone base64 key body runs. */
export function privateKeySpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let ends = true;
  for (let at = 0; ;) {
    const begin = KEY_FIRST.exec(text.slice(at));
    if (!begin) break;
    const from = at + begin.index + begin[0].length;
    const end = ends && KEY_END.exec(text.slice(from));
    if (!end) ends = false;
    // With no last line only up to the next first one, so no line is read twice.
    const next = end || KEY_FIRST.exec(text.slice(from));
    at = next ? from + next.index : text.length;
    spans.push(...keySpans(text, from, at, !end));
  }
  let at = 0;
  let run: [number, number][] = [];
  const lines = [...text.split('\n'), ''];
  for (const [i, line] of lines.entries()) {
    const last = run.length > 0 && KEY_REST.test(line) && KEY_END.test(lines[i + 1] ?? '');
    const part = last || KEY_FULL.test(line) || (run.length > 0 && KEY_BODY.test(line));
    if (part) run.push([at, at + line.length]);
    else {
      if (run.length > 1) spans.push(...run);
      run = [];
    }
    at += line.length + 1;
  }
  return spans;
}
