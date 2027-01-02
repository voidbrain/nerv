// F-173-T71: work that was right and a check refused is written down in one file, docs/work/refused/<date>-<check>-<hash>.json,
// with the check, the rule, the reason, the repository and the harness version: no text of the refused work, no path
// outside the repository. The same check with the same rule twice is a finding of the harness; the count over all
// projects is read elsewhere (the harness keeper), not here.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FOLDER = 'docs/work/refused';
const CHECK = /^[a-z0-9]+(?:[:.-][a-z0-9]+)*$/;
// a folder of the machine (POSIX, home or Windows drive), or one above the repository: a refusal names no place outside
// the repository. A route of the program (/api/items/) is none
const OUTSIDE =
  /(?:^|[\s"'(=`])(?:\/(?:Users|home|root|tmp|private|var|etc|opt|srv|mnt|media|usr|Volumes|Library|Applications)\/|~[\\/]|\.\.[\\/]|[A-Za-z]:[\\/])/;
const read = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const same = (a, b) => a.check === b.check && a.rule.toLowerCase() === b.rule.toLowerCase();

export function refusedWork(root, o, date) {
  const value = (k) => {
    const v = o[k]?.at(-1)?.trim();
    if (!v) throw Error(`--${k} is required`);
    if (/[\r\n]/.test(v)) throw Error(`--${k} is one line`);
    if (OUTSIDE.test(v)) throw Error(`--${k} names a path outside the repository: say what, not where`);
    return v;
  };
  const check = value('check');
  if (!CHECK.test(check)) throw Error("--check is the check's name, as in check:conventions");
  const entry = { check, rule: value('rule'), why: value('why') };
  const package_ = read(join(root, 'package.json'));
  const stamp = read(join(root, '.harness.json'));
  const version =
    stamp?.version ?? (existsSync(join(root, 'VERSION')) ? readFileSync(join(root, 'VERSION'), 'utf8').trim() : null);
  const repository = package_?.name ?? root.split(/[\\/]/).filter(Boolean).at(-1);
  const data = { ...entry, repository, harness: version ?? 'unknown' };
  const hash = createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0, 8);
  const name = `${date}-${check.replace(/[^a-z0-9]+/g, '-')}-${hash}.json`;
  const folder = join(root, FOLDER);
  if (existsSync(join(folder, name))) throw Error(`${FOLDER}/${name} already says this`);
  const earlier = (existsSync(folder) ? readdirSync(folder) : [])
    .filter((f) => f.endsWith('.json'))
    .map((f) => ({ path: `${FOLDER}/${f}`, data: read(join(folder, f)) }));
  const whole = (d) => typeof d?.check === 'string' && typeof d.rule === 'string';
  const damaged = earlier.filter((e) => !whole(e.data)).map((e) => e.path);
  const before = earlier.filter((e) => whole(e.data) && same(e.data, entry)).map((e) => e.path);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), JSON.stringify(data, null, 2) + '\n');
  const file = `${FOLDER}/${name}`;
  const again = before.length
    ? `\nThe same check with the same rule was refused before (${before.join(', ')}): a finding of the harness; bring ${file} to the harness.`
    : '';
  const unread = damaged.length
    ? `\n${damaged.join(', ')}: cannot be read, so not compared with this one: repair it, or take it back from git.`
    : '';
  return { file, say: `Wrote ${file}.${again}${unread}` };
}
