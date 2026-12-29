#!/usr/bin/env node
// Secrets, personal data and real places stay out of the repository (F-173-T12). Reads every tracked text file and names
// a hit by file, line and kind; the hit itself is never printed, because CI logs are public where the repository is.
//   node tools/check-private.mjs
// Settings: .harness.json "private": {
//   "places": [{ "name": "Colosseum, Rome", "lat": …, "lng": …, "km": 1 }],   public places tests may use
//   "allow": [{ "file": "docs/net.md", "kind": "private network address", "count": 1, "reason": "…" }] }
// An allowance is an exact count, so one more hit in that file fails. A secret can't be allowed: revoke and remove it.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const stamp = join(root, '.harness.json');
const cfg = (existsSync(stamp) && JSON.parse(readFileSync(stamp, 'utf8')).private) || {};
const MAX = 2 * 1024 * 1024;

const SECRETS = {
  // with a key's first line behind the header: the header alone is what code looks for
  'private key': /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----(?:\\n|\s|["'`+,])*[A-Za-z0-9+/=]{40,}/g,
  'GitHub token': /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/g,
  'Anthropic key': /\bsk-ant-[a-z0-9]+-[\w-]{32,}/g,
  'AWS key': /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  'Google key': /\bAIza[\w-]{35}\b/g,
  'Slack token': /\bxox[abprs]-[\w-]{20,}/g,
  'Telegram token': /\b\d{8,10}:AA[\w-]{32,33}\b/g,
};
const PERSONAL = {
  'e-mail address': /\b[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}\b/gi,
  'private network address': /(?<![\d.])(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![\d.])/g,
  'tailnet name': /\b[\w-]+\.tail[\w]+\.ts\.net\b/gi,
  // a serial has no shape of its own: a value with four digits or more behind its label or adb -s; an iPhone's has one
  'device serial':
    /(?:(?:\bserial(?:[ _-]?(?:number|no|nr))?|\bs\/n)\b["']?\s*[:=]\s*["'`]?|\badb\s+-s\s+)(?=(?:[A-Z-]*\d){4})[A-Z0-9][A-Z0-9-]{7,31}\b|\b0000[0-9A-F]{4}-[0-9A-F]{16}\b/gi,
};
// a placeholder: one character repeated, or the digits or letters in order
const PLACEHOLDER = /(.)\1{5}|1234567|abcdefg|emulator-/i;
// addresses nobody receives mail at, and the forms Git and package tools use
const INVENTED =
  /@(?:[\w-]+\.)*(?:example(?:\.(?:com|org|net))?|test|invalid|localhost|local|noreply\.github\.com|anthropic\.com)$|^(?:git|noreply|no-reply)@/i;
// a latitude beside a longitude, at four decimals or finer (about ten metres)
const PLACE =
  /\blat(?:itude)?\b["']?\s*[:=]\s*(-?\d{1,2}\.\d{4,})[^\n]{0,40}?\b(?:lng|lon|long|longitude)\b["']?\s*[:=]\s*(-?\d{1,3}\.\d{4,})/gi;

const places = cfg.places ?? [];
const near = (lat, lng) =>
  places.some((p) => {
    const y = (lat - p.lat) * 111.2;
    const x = (lng - p.lng) * 111.2 * Math.cos((p.lat * Math.PI) / 180);
    return Math.hypot(x, y) <= (p.km ?? 1);
  });

/** An invented key gives itself away: a few characters repeated, or a run where none comes twice (the alphabet). */
export function invented(key) {
  const body = key.replace(
    /^(?:gh[pousr]_|github_pat_|sk-ant-[a-z0-9]+-|AKIA|ASIA|AIza|xox[abprs]-|\d+:AA|-----[^-]+-----)/,
    '',
  );
  const distinct = new Set(body).size;
  return distinct === body.length || distinct <= body.length / 4;
}

/** [{ line, kind }] for one file's text. */
export function hits(text) {
  const out = [];
  const add = (kind, at) => out.push({ line: text.slice(0, at).split('\n').length, kind });
  for (const [kind, re] of Object.entries({ ...SECRETS, ...PERSONAL }))
    for (const m of text.matchAll(re)) {
      const fine = Object.hasOwn(SECRETS, kind)
        ? invented(m[0])
        : (kind === 'e-mail address' && INVENTED.test(m[0])) || (kind === 'device serial' && PLACEHOLDER.test(m[0]));
      if (!fine) add(kind, m.index);
    }
  for (const m of text.matchAll(PLACE)) if (!near(Number(m[1]), Number(m[2]))) add('real place', m.index);
  return out;
}

const problems = [];
const found = new Map();
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
for (const file of tracked.split('\0').filter(Boolean)) {
  const full = join(root, file);
  if (!existsSync(full)) continue;
  const info = lstatSync(full);
  if (!info.isFile() || info.size > MAX) continue;
  const text = readFileSync(full, 'utf8');
  if (text.includes('\0')) continue;
  for (const h of hits(text)) {
    const key = `${file}\n${h.kind}`;
    found.set(key, [...(found.get(key) ?? []), h.line]);
  }
}
for (const p of places)
  if (!p.name || !Number.isFinite(p.lat) || !Number.isFinite(p.lng) || (p.km ?? 1) > 5)
    problems.push('.harness.json private.places: each needs a name, lat, lng and at most 5 km');
for (const { file, kind, count, reason } of cfg.allow ?? []) {
  const key = `${file}\n${kind}`;
  const n = found.get(key)?.length ?? 0;
  if (Object.hasOwn(SECRETS, kind))
    problems.push(`${file}: a secret is never allowed (${kind}): revoke it and remove it`);
  else if (!reason?.trim()) problems.push(`${file}: the allowance for ${kind} needs a reason`);
  else if (n !== count) problems.push(`${file}: .harness.json allows ${count}, found ${n} (${kind})`);
  else found.delete(key);
}
for (const [key, lines] of found) {
  const [file, kind] = key.split('\n');
  for (const line of lines) problems.push(`${file}:${line}: ${kind}`);
}
for (const p of problems) console.log(p);
console.log(
  problems.length
    ? `${problems.length} private item(s) or wrong allowance(s).`
    : 'No secret, personal data or real place.',
);
process.exitCode = problems.length ? 1 : 0;
