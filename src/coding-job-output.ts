import type { Actor } from './actor.ts';
import type { CodingRunResult } from './coding-job-history.ts';
/**
 * F-090-T10: a coding job's live output (docs/decisions/coding-jobs.md, Stage 2): read-only, bounded to the newest
 * OUTPUT_BOUND characters, with tokens and secrets redacted before anything is kept. Text is kept by whole lines so a
 * secret split across two chunks is redacted as one; a reader resumes from the offset it last saw (a page reload).
 */

/** F-090-T10: one of the newest coding jobs, as the dashboard lists it. */
export interface CodingJobSummary {
  /** This run's id (a follow-up run has its own). */
  jobId: string;
  /** F-090-T12: the job whose worktree and branch the run uses (the first run's id). */
  worktreeJob: string;
  repoId: string;
  agent: string;
  model: string | null;
  /** F-213-T02: set when the job bills the owner's Console API credit (claude-sdk), not a subscription login. */
  billing?: 'api-credit';
  stepId: string | null;
  /** F-216-T03: the step's title, when its repository names one. */
  title?: string;
  started: string;
  /** F-216-T03: when it ended, and what it spent once that is known. */
  ended?: string | null;
  spend?: { tokens: number; costUsd: number };
  /** F-216-T03: the tokens the agent has reported while it runs; absent when it reports none before its end. */
  tokensSoFar?: number;
  /** B-387: `not_started` when the job was refused before its agent ran. */
  state: 'running' | 'completed' | 'failed' | 'cancelled' | 'not_started';
  /** F-216-T17: what the run came to, once the history keeps it (a job that ran to its end with failing tests is `failed`). */
  result?: CodingRunResult;
  /** F-173-T04: who acted, from the job record. */
  actor?: Actor;
  /** B-368-T03: an agent outside NERV's runner (`nerv queue N start`): listed read-only, with no output, stop or follow-up. */
  external?: true;
  /** B-368-T04: what an outside agent says it is doing, and its PR, when it named one. */
  what?: string;
  pr?: number;
  /** F-216-T11: its folder is gone, so it cannot be asked for changes. */
  noFolder?: true;
  /** B-614: it waits for its usage limit: it goes on by itself, once, after this time (ISO), unless the owner stops it. */
  goesOn?: string;
  /** F-216-T11: what a failed or stopped job was started with (`coding.start_job`); only the job's page has it. */
  retry?: CodingJobRetry;
  /** F-216-T08: what NERV did with the work a failed run left; only the job's page has it. */
  leftover?: string;
}

/**
 * B-614: whether a run went on in its job's session after a usage limit (`CodingJobs.resumeLimited` names it so). Since
 * Claude Code 2.1.277 what it reports as used includes the run before; an older one counts it alone: a number that is
 * at most right.
 */
export const wentOn = (runId: string): boolean => /-l[0-9a-f]{4}$/.test(runId);

export interface CodingJobRetry {
  repoId: string;
  agent: string;
  model?: string;
  stepId?: string;
  prompt: string;
  steps?: string[];
}

/**
 * B-387-T02: Open the PR and Ask for changes belong to a job that ran and ended; a running job has Stop, and a job
 * refused before its agent ran has no branch to open or change.
 */
export const offersJobActions = (state: CodingJobSummary['state']): boolean =>
  state !== 'running' && state !== 'not_started';

/** The newest output kept per job, in characters. */
export const OUTPUT_BOUND = 64 * 1024;
/** A line with no newline yet is held back up to this long; then all but its end is redacted and kept. */
const PENDING_BOUND = 4096;

/**
 * B-550-T04: a JSON value, `n` backslashes before each of its quotes: 0, or 1, 3 or 7 in JSON that is itself a string,
 * one, two or three deep. A quote within the value has 2n + 1 of them, a backslash within it 2n + 2. It ends at its
 * closing quote, or where the text around it does: at a quote with fewer, or at the end of the line.
 */
const nestedValue = (n: number): RegExp => {
  const own = String.raw`\\{${2 * n + 2}}`;
  return new RegExp(
    String.raw`((?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}\\{${n}}"\s*:\s*\\{${n}}")(?!\\{${n}}")` +
      String.raw`[^"\\\n]*(?:(?:\\+[^"\\\n]|(?:${own})*\\{${2 * n + 1}}")[^"\\\n]*)*` +
      String.raw`(?:(?:${own})*(\\{${n}}")|\\*(?=["\n]|$))`,
    'gi',
  );
};

/** B-565-T02: Markdown marks (`*`, a backtick) may stand before any character of a token: bold or code cut it. */
const marked = (chars: string, count: string): string => String.raw`(?:[*\x60]{0,4}${chars})${count}`;
/** The letters a token starts with, which marks may cut too (`**ghp**_…`); `[…]` is one letter of several. */
const cut = (head: string): string => (head.match(/\[[^\]]+\]|./g) ?? []).join(String.raw`[*\x60]{0,4}`);
/** A token that follows no letter or digit (the `_` or `*` of italics may) and is followed by none. */
const token = (head: string, chars: string, count: string): RegExp =>
  new RegExp(String.raw`(?<![A-Za-z0-9])${head}${marked(chars, count)}(?![A-Za-z0-9])`, 'g');

const MARKED_PATTERNS: RegExp[] = [
  // What stands after a mark right behind a hidden token is the rest of it.
  /\[redacted\](?:[*`]{1,4}[\w-]+)+/g,
  token(cut('gh[pousr]_'), '[A-Za-z0-9]', '{20,}'),
  token(cut('github_pat_'), '[A-Za-z0-9_]', '{20,}'),
  token(cut('sk-'), '[A-Za-z0-9_-]', '{20,}'),
  token(cut('AKIA'), '[A-Z0-9]', '{16}'),
  token(cut('xox[abprs]-'), '[A-Za-z0-9-]', '{10,}'),
  new RegExp(
    String.raw`(?<![\w-])${cut('eyJ')}${marked('[\\w-]', '{10,400}')}\.${cut('eyJ')}${marked('[\\w-]', '{10,}')}(?:\.(?:[*\x60]{0,4}[\w-])*)?`,
    'g',
  ),
  new RegExp(String.raw`\b${cut('AIza')}${marked('[\\w-]', '{35}')}`, 'g'),
  // B-565-T02: a name in bold, italics or code (`**password**: x`) is a name; a lone `_` before it is no word.
  /(?<![A-Za-z0-9])(?<![A-Za-z0-9]_)((?:password|passwd|passphrase)[*_`]{0,3}\s{0,20}[=:][*_`]{0,3}\s{0,20}")[^"\n]+(")/gi,
  /(?<![A-Za-z0-9])(?<![A-Za-z0-9]_)((?:password|passwd|passphrase)[*_`]{0,3}\s{0,20}[=:][*_`]{0,3}\s{0,20}')[^'\n]+(')/gi,
  /^([ \t]*(?:[-*] )?[*_`]{0,3}(?:password|passwd|passphrase)[*_`]{0,3}[ \t]{0,20}:(?:[*_`]{0,3}[ \t]{1,20}|(?![*_`]{1,3}[ \t])))[^\s()[\]{}<>|&?"'`=;]+(?: [^\s()[\]{}<>|&?"'`=;]+)+$/gim,
  /(?<![A-Za-z0-9])(?<![A-Za-z0-9]_)((?:Bearer|token|Token)[*_`]{0,3}\s+)[A-Za-z0-9._~+/=-]{16,}/g,
  /((?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Z0-9_]{0,40}[*`]{0,3}\s*[=:][*`]{0,3}\s*)\S+/g,
  /(?<![A-Za-z0-9])(?<![A-Za-z0-9]_)((?:password|passwd|secret|token|api_?key)[*_`]{0,3}\s*[=:][*_`]{0,3}\s*)\S+/gi,
];

const SECRET_PATTERNS: RegExp[] = [
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}\b/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  // F-174-T13: a signed web token (JWT), a Google key, and the keys AWS, WireGuard and kubectl keep in their files.
  /(?<![\w-])eyJ[\w-]{10,400}\.eyJ[\w-]{10,}(?:\.[\w-]*)?/g,
  /\bAIza[\w-]{35}/g,
  // B-598-T02: GitLab, npm, Hugging Face and Stripe say in the first letters whose token it is; a Telegram bot's has its number.
  /\bglpat-[\w-]{15,}/g,
  /\b(?:npm|hf)_[A-Za-z0-9]{20,}\b/g,
  /\b[sr]k_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
  /(?<![\w:])\d{8,10}:[\w-]{30,}/g,
  /((?:secret_?access_?key|session_?token)["']?\s{0,20}[=:]\s{0,20}["']?)[A-Za-z0-9/+]{40,}={0,2}(?![\w(.])/gi,
  /\b((?:PrivateKey|PresharedKey)\s{0,20}=\s{0,20})[A-Za-z0-9+/]{43}=/g,
  /\b(client-key-data["']?\s{0,20}:\s{0,20}["']?)[A-Za-z0-9+/]{16,}={0,2}/g,
  // F-174-T13: a password of more than one word: in quotes, or to the end of a line that has nothing of code in it.
  /\b((?:password|passwd|passphrase)\s{0,20}[=:]\s{0,20}")[^"\n]+(")/gi,
  /\b((?:password|passwd|passphrase)\s{0,20}[=:]\s{0,20}')[^'\n]+(')/gi,
  /^([ \t]*(?:[-*] )?(?:password|passwd|passphrase)[ \t]{0,20}:[ \t]{0,20})[^\s()[\]{}<>|&?"'`=;]+(?: [^\s()[\]{}<>|&?"'`=;]+)+$/gim,
  // F-174-T13: DB_PASS as an env file or YAML has it; `const MAX_PASS = 3` is code.
  /((?:^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*_PASS[ \t]*=[ \t]*|_PASS(?:=|:[ \t]+)))(?:"[^"\n]*"|'[^'\n]*'|\S+)/gm,
  // F-174-T69: DB_PASSPHRASE and DB_PWD likewise; `START_PWD=$(pwd)` keeps a folder and `const MAX_PWD = 3` is code.
  /((?:^[ \t]*(?:export[ \t]+)?[A-Z0-9_]*_(?:PASSPHRASE|PWD)[ \t]*=[ \t]*|_(?:PASSPHRASE|PWD)(?:=|:[ \t]+)))(?!"?\$(?:\(pwd\)|\{?PWD\b))(?:"[^"\n]*"|'[^'\n]*'|\S+)/gm,
  // F-174-T69: db_pass= at the start of a line, as an env file has it, takes any value; elsewhere `f(db_pass=given)` is code.
  /^((?:export[ \t]+)?[a-z0-9_]*_(?:pass|pwd|passphrase)=)(?:"[^"\n]*"|'[^'\n]*'|\S+)/gm,
  /(_(?:pass|pwd|passphrase)=)(?:"[^"\n]+"|'[^'\n]+'|[^\s=,;()[\]{}"'`]+={0,2}(?=[\s"'`&]|$))/gm,
  /\b(Bearer|token|Token)\s+[A-Za-z0-9._~+/=-]{16,}/g,
  // A JSON value to its closing quote, an escaped quote in it included.
  /((?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}"\s*:\s*")(?!")[^"\\]*(?:\\[^][^"\\]*)*(")/gi,
  ...[0, 1, 3, 7].map(nestedValue),
  // A JSON value, also in JSON that is itself a string (\"token\": \"…\"), and one cut before its closing quote.
  /((?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}\\*"\s*:\s*\\*")(?!\\*")(?:[^"\\]*(?:\\+[^"\\]+)*(\\*")|[^"\n]+$)/gi,
  // B-565-T02: in `**password:** x` the marks are not the value, unless another name follows them.
  /((?:TOKEN|SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Z0-9_]{0,40}\s*[=:](?:[*_`]{1,3}[ \t]{1,20}(?!\S{0,40}(?:[Pp]assw|PASSW|[Ss]ecret|SECRET|[Tt]oken|TOKEN|[Kk]ey|KEY)\S{0,40}\s{0,20}[=:])|\s*))\S+/g,
  /\b((?:password|passwd|secret|token|api_?key)\s*[=:](?:[*_`]{1,3}[ \t]{1,20}(?!\S{0,40}(?:password|passwd|secret|token|key)\S{0,40}\s{0,20}[=:])|\s*))\S+/gi,
  // B-550-T02: the password of a web address (https://user:password@host), which git can print for a remote.
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'`]*:)[^\s/"'`]+(@)/gi,
  // After all of them, so that what these add never takes the name or the start of another secret.
  ...MARKED_PATTERNS,
];

/** A secret's name up to where its value starts, which may come with the next line. */
const NAME =
  /(?:\bBearer[*`]{0,3}\s|(?:token|secret|password|passwd|api_?key|key)[a-z0-9_]{0,40}\\*"?[*`]{0,3})\s{0,200}(?:[=:][*`]{0,3}\s{0,200}(?:\\*"\s{0,200})?)?/gi;
/**
 * B-550-T07: a JSON value whose closing quote has not come. That quote can come on a later line, and hides all before
 * it: the text waits for it, up to PENDING_BOUND characters.
 */
const UNCLOSED =
  /(?:token|secret|password|passwd|api_?key|key)[a-z_]{0,40}(?:"\s*:\s*"[^"\\]*(?:\\[^][^"\\]*)*\\?|\\*"\s*:\s*\\*"[^"]*)$/i;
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
const KEY_UNDECIDED = new RegExp(
  String.raw`${KEY_LINE}\\*(?:${QUOTE}${GAP}(?:,${GAP}(?:\\*|${QUOTE}[A-Za-z0-9+/=-]{0,15}))?)?`,
  'g',
);
const KEY_MARKER = /-----(?:BEGIN|END) [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
/** Longer than a key's first or last line and than any name or prefix above: with this much after it, each is seen. */
const HELD_BACK = 512;

/**
 * B-550-T02: where `text` can be let go, at `cut` or before: never within a secret, which neither half would show to
 * be one, and never after a secret's name, or a key's first line, before what follows is seen (B-550-T05). Each
 * pattern reads the text once: this runs on every chunk a job prints.
 */
function safeCut(text: string, cut: number): number {
  let at = cut;
  // One name back is enough: a name before that one is followed by a name, not by its value.
  for (const m of text.matchAll(NAME)) {
    if (m.index >= cut) break;
    if (m.index + m[0].length >= cut) at = m.index;
  }
  // A private key's lines wait until what they are is seen: its last line, or a line that is not a key's (B-565-T03).
  for (const r of keyRegions(text)) {
    if (r.begin >= cut) break;
    const stop = { at: -1 };
    if (r.open && r.to >= cut) keySpans(text, r.from, cut, true, stop);
    if (r.open ? r.to >= cut && stop.at < 0 : r.after > cut) at = Math.min(at, r.begin);
  }
  const spans: { from: number; to: number }[] = [];
  for (const pattern of [...SECRET_PATTERNS, KEY_MARKER])
    for (const m of text.matchAll(pattern)) spans.push({ from: m.index, to: m.index + m[0].length - 1 });
  for (const m of text.matchAll(KEY_UNDECIDED)) spans.push({ from: m.index, to: m.index + m[0].length });
  const open = UNCLOSED.exec(text);
  if (open && text.length - open.index <= PENDING_BOUND) spans.push({ from: open.index, to: text.length });
  // From the last to the first: a step back can only land in one that starts earlier.
  spans.sort((a, b) => b.from - a.from);
  for (const { from, to } of spans) if (from < at && at <= to) at = from;
  return at;
}

/**
 * B-550-T06: a held secret longer than all that is kept: its start and its newest end say as much. A run of backslashes
 * says whether the quote after it ends the value, so none is cut in two: the start's last run goes, and the end's first
 * one stays, a long one shortened by sixteens, which means the same at every depth nestedValue reads.
 */
function shorten(text: string): string {
  let from = text.length - HELD_BACK;
  let to = from;
  while (text[from - 1] === '\\') from--;
  while (text[to] === '\\') to++;
  const run = to > from && text[from] === '\\' ? to - from : 0;
  const kept = run < 32 ? run : 16 + (run % 16);
  return text.slice(0, PENDING_BOUND).replace(/\\+$/, '') + '\\'.repeat(kept) + text.slice(from + run);
}

/** Where each private key's lines are: after its first line, up to its last line or, with none (`open`), the next first line. */
function keyRegions(text: string): { begin: number; from: number; to: number; after: number; open: boolean }[] {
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
function hideKeys(text: string): string {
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

/** Hides what a pattern finds, except a match that `keep` takes for ordinary text. */
export function hideMatches(
  text: string,
  patterns: readonly RegExp[],
  keep?: (m: { value: string; rest: string; match: string; before: string }) => boolean,
): string {
  let out = text;
  for (const pattern of patterns)
    out = out.replace(pattern, (match: string, ...rest: unknown[]) => {
      // B-550: after the groups come the offset and the whole text, which is no group (no pattern here names a group).
      const [before, after] = around(match, rest.slice(0, -2));
      const [at, whole] = rest.slice(-2) as [number, string];
      const value = match.slice(before.length, match.length - after.length);
      if (
        keep?.({
          value,
          rest: whole.slice(at + before.length, at + before.length + 200),
          match,
          before: whole[at - 1] ?? '',
        })
      )
        return match;
      return `${before}[redacted]${after}`;
    });
  return out;
}

/** Hides tokens, keys and secret values; everything else of the line stays. */
export function redactOutput(text: string): string {
  return redactExcept(text);
}

/** `redactOutput`, except for what `keep` takes for ordinary text. */
export function redactExcept(text: string, keep?: Parameters<typeof hideMatches>[2]): string {
  return hideMatches(hideKeys(text), SECRET_PATTERNS, keep);
}

/** What of a match stays: a secret's name before it, its closing quote after it. */
function around(match: string, groups: readonly unknown[]): [before: string, after: string] {
  const [name, end] = groups.filter((g): g is string => typeof g === 'string');
  if (!name || !match.startsWith(name)) return ['', ''];
  const gap = /^\s*/.exec(match.slice(name.length))![0];
  return [name + gap, end && match.endsWith(end) ? end : ''];
}

/** A line of a private key's body, alone or as a string in a list: base64 of a length no word has, or a key header. */
const KEY_BODY =
  /^\s*["'`]?(?:[A-Za-z0-9+/]{16,}={0,2}|[A-Za-z0-9+/]+={1,2}|(?:Proc-Type|DEK-Info):.*)(?:\\n)?["'`]?,?\s*$/;
/** A full line of one, whose key may have started before the text; a hash (hex) has no capitals beside small letters. */
const KEY_FULL = /^\s*["'`]?(?=[a-z0-9+/]{0,75}[A-Z])(?=[A-Z0-9+/]{0,75}[a-z])[A-Za-z0-9+/]{60,76}(?:\\n)?["'`]?,?\s*$/;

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
function keySpans(text: string, from: number, to: number, open: boolean, stop?: { at: number }): [number, number][] {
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

/** Where the secrets of a part of a file are, in order and apart. A job writes this text: a long one may take no time. */
function secretSpans(text: string): [from: number, to: number][] {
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
  for (const pattern of SECRET_PATTERNS)
    for (const m of text.matchAll(pattern)) {
      const [before, after] = around(m[0], m.slice(1));
      spans.push([m.index + before.length, m.index + m[0].length - after.length]);
    }
  const apart: [number, number][] = [];
  for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
    const last = apart.at(-1);
    if (last && from < last[1]) last[1] = Math.max(last[1], to);
    else apart.push([from, to]);
  }
  return apart;
}
/**
 * F-216-T07: a secret that the end of a text may have cut in two, too short for the patterns above: a token's own first
 * letters, or a value right after its name (a group, which stays). None is how a text of ordinary words ends.
 */
const CUT_PATTERNS: RegExp[] = [
  /(?<![A-Za-z0-9])(?:gh[pousr]_|github_pat_|xox[abprs]-|AKIA|AIza|glpat-|[sr]k_live_)[\w-]*$/,
  /(?<![\w-])eyJ[\w-]*(?:\.[\w-]*){0,2}$/,
  // `sk-learn` is a word: a key has a digit, or its maker's name.
  /(?<![A-Za-z0-9])sk-(?:ant-|proj-|(?=[\w-]*\d))[\w-]*$/,
  /\b((?:Bearer|token)\s{1,20})(?=\S*\d)(?=\S*[a-z])[\w.~+/=-]{6,}$/i,
  /\b((?:PrivateKey|PresharedKey|secret_?access_?key|session_?token|client-key-data)["']?\s{0,20}[=:]\s{0,20}["']?)[A-Za-z0-9+/]{4,}$/i,
  // A number there is a port.
  /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s/:@"'`]{0,200}:)(?!\d+$)[^\s/"'`]+$/i,
];

function cutSpan(text: string): [from: number, to: number][] {
  const start = Math.max(text.length - HELD_BACK, 0);
  const end = text.slice(start);
  for (const pattern of CUT_PATTERNS) {
    const m = pattern.exec(end);
    if (m) return [[start + m.index + (m[1]?.length ?? 0), text.length]];
  }
  return [];
}

/**
 * F-216-T07: the text messages of one job, each shown apart from the one before it: hides the parts of a secret that
 * runs from one into the next. The rest of a secret already whole before the break is hidden only when it reads like
 * one (a digit, or a capital after a small letter), for a message often starts with an ordinary word.
 */
export class SplitSecrets {
  private before = '';
  private lastIn = '';
  private lastOut = '';

  /**
   * F-216-T22: a run's end result repeats its last message: `text` as `next` showed it, when it is that message, so that
   * the half of a secret begun in the message before stays hidden in the summary too.
   */
  final(text: string): string {
    return this.lastIn && text === this.lastIn ? this.lastOut : text;
  }

  /** `text`, the next message, without what is part of a split secret; the caller hides the whole ones as ever. */
  next(text: string): string {
    this.lastOut = this.hide(text);
    this.lastIn = text;
    return this.lastOut;
  }

  private hide(text: string): string {
    const before = this.before;
    const at = before.length;
    const joined = before + text;
    this.before = (/\s/.test(text) ? text : joined).slice(-PENDING_BOUND);
    const unfinished = cutSpan(before).length > 0 && !secretSpans(before).some(([, to]) => to === at);
    const spans = [...secretSpans(joined), ...cutSpan(joined)].flatMap(([from, to]): [number, number][] => {
      if (to <= at) return [];
      // It starts further on: a secret of this message alone, or a line of a key that began before.
      if (joined.slice(at, from).trim()) return [[from - at, to - at]];
      const begin = Math.max(from, at);
      // Without a quote before it the value is one word: what follows is the message.
      const end = /["'`]/.test(joined[from - 1] ?? '')
        ? to
        : Math.min(to, begin + /^\S*/.exec(joined.slice(begin))![0].length);
      return unfinished || /\d|[a-z][A-Z]/.test(joined.slice(begin, end)) ? [[begin - at, end - at]] : [];
    });
    spans.push(...cutSpan(text));
    spans.sort((a, b) => a[0] - b[0]);
    let out = '';
    let done = 0;
    for (const [from, to] of spans) {
      if (from >= done && from < to) out += `${text.slice(done, from)}[redacted]`;
      done = Math.max(done, to);
    }
    return out + text.slice(done);
  }
}

const endOfLine = (text: string, from: number): number => {
  const at = text.indexOf('\n', from);
  return at < 0 ? text.length : at;
};

/** F-216-T06: why a job has no actions to show, though its runner's are read. */
export const NOT_KEPT_REASON = 'the actions of this job are no longer kept';

/** F-216-T04: the most of one file the page gets, in bytes. */
export const MAX_TEXT = 256 * 1024;

/** F-216-T04: a file's whole text with its secrets hidden, and nothing else of it: the owner reads it before approving. */
export function redactFile(text: string): { text: string; hidden: boolean } {
  let out = '';
  let done = 0;
  for (const [from, to] of secretSpans(text)) {
    if (from === to) continue;
    out += `${text.slice(done, from)}[redacted]`;
    done = to;
  }
  return { text: out + text.slice(done), hidden: done > 0 };
}

/**
 * B-565: `redactOutput` for a git diff, which the owner reads before approving it: each hunk by itself, its old and its
 * new text each without the signs, so what is hidden takes no sign, no other line and no other file with it. `hidden`
 * counts the values hidden, a key's lines in a row as one.
 */
export function redactDiff(diff: string): { text: string; hidden: number } {
  const lines = diff.split('\n');
  let hidden = 0;
  for (let at = 0; at < lines.length; at++) {
    const head = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[at]!);
    // Git ends a hunk's first line with a line of the file above it, which can be a key's.
    const above = head ? lines[at]!.slice(head[0].length + 1) : '';
    const shown = KEY_FULL.test(above) ? `${head![0]} [redacted]` : redactOutput(lines[at]!);
    if (shown !== lines[at]) hidden++;
    lines[at] = shown;
    if (!head) continue;
    // The counts say where the hunk ends: a removed line can look like a file's header ("--- x"). An unchanged empty
    // line can come without its space (diff.suppressBlankEmpty).
    let old = Number(head[1] ?? 1);
    let now = Number(head[2] ?? 1);
    const start = at + 1;
    while (at + 1 < lines.length && (old > 0 || now > 0 || lines[at + 1]!.startsWith('\\'))) {
      const sign = lines[++at]![0];
      if (sign !== '+' && sign !== '\\') old--;
      if (sign !== '-' && sign !== '\\') now--;
    }
    const hunk = lines.slice(start, at + 1);
    const found = hunk.map((): [number, number][] => []);
    for (const side of ['-', '+']) {
      const own = hunk.flatMap((line, i) => ([side, ' ', undefined].includes(line[0]) ? [i] : []));
      const spans = secretSpans(own.map((i) => hunk[i]!.slice(1)).join('\n'));
      let from = 0;
      let first = 0;
      for (const i of own) {
        const size = hunk[i]!.slice(1).length;
        while (first < spans.length && spans[first]![1] <= from) first++;
        for (let s = first; s < spans.length && spans[s]![0] < from + size; s++) {
          const span: [number, number] = [Math.max(spans[s]![0] - from, 0), Math.min(spans[s]![1] - from, size)];
          if (span[0] < span[1]) found[i]!.push(span);
        }
        from += size + 1;
      }
    }
    let whole = false;
    for (const [i, spans] of found.entries()) {
      const text = hunk[i]!.slice(1);
      let out = '';
      let done = 0;
      let parts = 0;
      for (const [from, to] of spans.sort((a, b) => a[0] - b[0])) {
        if (from >= done) {
          out += `${text.slice(done, from)}[redacted]`;
          parts++;
        }
        done = Math.max(done, to);
      }
      const all = parts === 1 && spans[0]![0] === 0 && done === text.length;
      if (!(all && whole)) hidden += parts;
      whole = all;
      if (parts) lines[start + i] = hunk[i]![0] + out + text.slice(done);
    }
  }
  return { text: lines.join('\n'), hidden };
}

export interface OutputRead {
  /** Text after the offset asked for (or from the oldest kept, when that was dropped). */
  text: string;
  /** The offset to resume from. */
  offset: number;
  /** Output older than the offset asked for was dropped by the bound. */
  truncated: boolean;
  /** The job has ended: nothing more will come. */
  done: boolean;
}

/** B-577: the most one answer carries, in bytes of JSON: an answer between NERV's processes holds 64 KB. */
export const OUTPUT_PART = 32 * 1024;

/** B-577: what fits in one answer of `read`, from its start; its offset leads to the rest, and only the last is done. */
export function outputPart(read: OutputRead): OutputRead {
  const bytes = (length: number) => Buffer.byteLength(JSON.stringify(read.text.slice(0, length)));
  if (bytes(read.text.length) <= OUTPUT_PART) return read;
  let fits = 0;
  let over = read.text.length;
  while (over - fits > 1) {
    const middle = (fits + over) >> 1;
    if (bytes(middle) <= OUTPUT_PART) fits = middle;
    else over = middle;
  }
  return { ...read, text: read.text.slice(0, fits), offset: read.offset - (read.text.length - fits), done: false };
}

export class JobOutput {
  private kept = '';
  /** Offset of the first kept character in the job's whole (redacted) output. */
  private start = 0;
  private pending = '';
  private ended = false;
  /** B-550-T06: a long text held back is read again at a line's end or once it is this long: for every few characters is slow. */
  private readAt = 0;

  append(chunk: string): void {
    if (this.ended) return;
    this.pending += chunk;
    if (this.pending.length < this.readAt && !chunk.includes('\n')) return;
    let cut = this.pending.lastIndexOf('\n') + 1;
    if (this.pending.length - cut > PENDING_BOUND) cut = this.pending.length - HELD_BACK;
    if (!cut) return;
    cut = safeCut(this.pending, cut);
    this.keep(this.pending.slice(0, cut));
    this.pending = this.pending.slice(cut);
    if (this.pending.length > OUTPUT_BOUND) this.pending = shorten(this.pending);
    this.readAt = this.pending.length > PENDING_BOUND ? this.pending.length + HELD_BACK : 0;
  }

  end(): void {
    if (this.ended) return;
    if (this.pending) this.keep(this.pending);
    this.pending = '';
    this.ended = true;
  }

  read(after: number): OutputRead {
    const offset = this.start + this.kept.length;
    const from = Math.max(after, this.start);
    return {
      text: from >= offset ? '' : this.kept.slice(from - this.start),
      offset,
      truncated: after < this.start,
      done: this.ended,
    };
  }

  private keep(text: string): void {
    this.kept += redactOutput(text);
    if (this.kept.length > OUTPUT_BOUND) {
      const drop = this.kept.length - OUTPUT_BOUND;
      this.kept = this.kept.slice(drop);
      this.start += drop;
    }
  }
}

/** Server-sent events of the output stream, read from any chunking (the dashboard's side). */
export function readOutputEvents(
  pending: string,
  chunk: string,
): { pending: string; events: { event: string; data: unknown }[] } {
  let rest = pending + chunk;
  const events: { event: string; data: unknown }[] = [];
  let end: number;
  while ((end = rest.indexOf('\n\n')) >= 0) {
    const block = rest.slice(0, end).split('\n');
    rest = rest.slice(end + 2);
    const event = block.find((l) => l.startsWith('event: '))?.slice(7);
    const data = block.find((l) => l.startsWith('data: '))?.slice(6);
    if (!event || data === undefined) continue;
    try {
      events.push({ event, data: JSON.parse(data) });
    } catch {
      /* a malformed event is skipped */
    }
  }
  if (rest.length > OUTPUT_BOUND * 2) throw new Error('Job output event exceeds bound.');
  return { pending: rest, events };
}
