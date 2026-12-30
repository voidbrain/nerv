// "NERV first" (owner, 2026-12-30): a decision, a rule or a plan is written in NERV, or in the project it is about. An
// assistant's own note (~/.claude/projects/*/memory/*.md) holds at most a link to it. guard.mjs asks this for each write
// from a session; what a note must have is one of
//   a mark     the line "Private: stays in this note": a fact about a person, a home, a machine or a habit, which
//              belongs in no repository
//   a link     a page under docs/ that exists in this project, in NERV or in the project named before it
//              (NERV/docs/decisions/x.md), or <project>:<ID> of a record or a step that exists
// The index MEMORY.md holds one short line for each note: "- [Title](file.md): what it is about".
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { handedOver, parts, startOf, wordsOf } from './shell-words.mjs';

const MARK = /^\W*private: stays in this note\W*$/im;
const read = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const isProject = (dir) => existsSync(join(dir, '.harness.json'));
const above = (dir, stop) => {
  const out = [];
  for (let d = resolve(dir); d !== stop && dirname(d) !== d; d = dirname(d)) out.push(d);
  return out;
};
/** The projects a session can name: its own first, then those that share a folder with it. */
function projects(starts, home) {
  const all = new Map();
  const add = (dir) =>
    isProject(dir) && !all.has(basename(dir).toLowerCase()) && all.set(basename(dir).toLowerCase(), dir);
  const folders = starts.flatMap((dir) => above(dir, resolve(home)));
  folders.forEach(add);
  const own = [...all.values()];
  for (const folder of new Set(folders)) {
    try {
      for (const e of readdirSync(folder, { withFileTypes: true })) if (e.isDirectory()) add(join(folder, e.name));
    } catch {
      /* a folder this session may not list */
    }
  }
  return { own, all };
}
/** Whether a project has this file: here, or on its default branch when this checkout is behind. */
function has(dir, path) {
  if (existsSync(join(dir, path))) return true;
  try {
    execFileSync('git', ['-C', dir, 'cat-file', '-e', `origin/HEAD:${path}`], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
/** Whether a project has this record or step: its file, or a heading or row of the backlog or an archive. */
function hasId(dir, id) {
  const work = ['records', 'tasks'].flatMap((kind) => ['json', 'md'].map((ext) => `docs/work/${kind}/${id}.${ext}`));
  if (work.some((path) => has(dir, path))) return true;
  const archive = join(dir, 'docs/archive');
  const old = existsSync(archive) ? readdirSync(archive).map((f) => join(archive, f)) : [];
  return [join(dir, 'docs/BACKLOG.md'), ...old].some((f) =>
    (read(f) ?? '')
      .split('\n')
      .some((l) => /^(?:#+|\||[-*]) /.test(l) && (l.match(/[A-Z]{1,3}-\d{3,}(?:-T\d+)?/g) ?? []).includes(id)),
  );
}
function links(text, { own, all }) {
  for (const [, name, id] of text.matchAll(/([\w.-]+):([A-Z]{1,3}-\d{3,}(?:-T\d+)?)\b/g))
    if (all.has(name.toLowerCase()) && hasId(all.get(name.toLowerCase()), id)) return true;
  for (const [, name, path] of text.matchAll(/(?:([\w.-]+)[:/])?\b(docs\/[\w./-]+\.(?:md|json))\b/g)) {
    if (!name || name === '.') {
      if ([...own, all.get('nerv')].some((dir) => dir && has(dir, path))) return true;
    } else if (all.has(name.toLowerCase()) && has(all.get(name.toLowerCase()), path)) return true;
  }
  return false;
}
/** What is wrong with a note that would say `text`, or ''. */
function wrong(file, text, known) {
  if (text === null) return 'the guard cannot read what it would say: use Write or Edit';
  if (!text.trim()) return '';
  if (basename(file) === 'MEMORY.md') {
    const line = text
      .split('\n')
      .find((l) => l.trim() && !/^(#|<!--|---$|- \[[^\]]+\]\([^)]+\).{0,200}$)/.test(l.trim()));
    return line ? `the index holds one short link for each note, not "${line.trim().slice(0, 60)}"` : '';
  }
  if (MARK.test(text) || links(text, known)) return '';
  return 'it has no line "Private: stays in this note", and no link to a page or a record that exists (docs/…, or <project>:<ID>)';
}

/** The writes of a command line: { file, text }, text null when nobody can tell before it runs. */
export function writes(command, cwd, home, vars = new Map(), depth = 0) {
  const found = [];
  let here = cwd;
  const at = (word) => {
    const path = word
      .replace(/\$\{?(\w+)\}?/g, (all, name) => vars.get(name) ?? (name === 'HOME' ? home : all))
      .replace(/^~(?=\/|$)/, home);
    return isAbsolute(path) ? path : resolve(here, path);
  };
  // what each heredoc says, by the line that opens it
  const bodies = [];
  const lines = command.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const end = /<<-?\s*(['"]?)([\w.-]+)\1/.exec(lines[i])?.[2];
    const to = end ? lines.findIndex((l, k) => k > i && l.trim() === end) : -1;
    if (to > 0) {
      bodies.push({ line: lines[i], text: lines.slice(i + 1, to).join('\n') });
      i = to;
    }
  }
  let piped = null;
  for (const { text, end, subs } of parts(command)) {
    if (!text) continue;
    const w = wordsOf(text, true); // where the output goes is what it asks
    for (const x of w) {
      const set = /^(\w+)=(.*)$/.exec(x);
      if (!set) break;
      vars.set(set[1], at(set[2].replace(/^["']|["']$/g, '')));
    }
    const targets = [];
    const rest = [];
    const all = w.filter((x) => x !== '<<');
    for (let i = 0; i < all.length; i++) {
      const to = /^(?:\d*|&)(>>?)\|?(.*)$/.exec(all[i]);
      if (to) targets.push({ word: to[2] || all[++i], adds: to[1] === '>>' });
      else rest.push(all[i]);
    }
    const [name = '', ...plain] = rest.slice(startOf(rest));
    const tool = basename(name);
    if (tool === 'cd') here = at(plain.find((x) => !x.startsWith('-')) ?? '~');
    const files = plain.filter((x) => !x.startsWith('-'));
    // what the command says: its heredoc, its words, the files it prints, or what is piped into it
    const body = bodies.find(
      (b) => targets.some((t) => t.word && b.line.includes(t.word)) || (tool === 'tee' && b.line.includes(text)),
    );
    const joined = (list) => (list.some((x) => x === null) ? null : list.join('\n'));
    let says = null;
    if (body) says = body.text;
    else if (tool === 'echo' || tool === 'printf') says = plain.join(' ').replace(/\\n/g, '\n');
    else if (tool === 'cat' && files.length) says = joined(files.map((f) => read(at(f))));
    else if (tool === 'tee') says = piped;
    if (tool === 'tee')
      for (const f of files) targets.push({ word: f, adds: plain.some((x) => /^(-a|--append)$/.test(x)) });
    for (const { word, adds } of targets.filter((t) => t.word))
      found.push({ file: at(word), text: adds && says !== null ? `${read(at(word)) ?? ''}\n${says}` : says });
    if (/^(cp|mv|install|rsync)$/.test(tool) && files.length > 1) {
      const to = at(files.at(-1));
      const isFolder = /\/$/.test(files.at(-1)) || (existsSync(to) && statSync(to).isDirectory());
      for (const f of files.slice(0, -1))
        found.push({ file: isFolder ? join(to, basename(f)) : to, text: read(at(f)) });
    }
    // an edit in place: the note as it is must pass already
    if (/^(sed|perl|gsed)$/.test(tool) && plain.some((x) => /^-\w*i|^--in-place/.test(x)))
      for (const f of files) if (existsSync(at(f))) found.push({ file: at(f), text: read(at(f)) });
    piped = end === '|' ? says : null;
    if (depth < 2)
      for (const x of [...subs, ...handedOver(w)]) found.push(...writes(x, here, home, new Map(vars), depth + 1));
  }
  return found;
}
const edited = (file, edits) =>
  edits.reduce(
    (text, { old_string: old = '', new_string: now = '', replace_all: every }) => {
      if (!old) return `${text}${now}`;
      return every ? text.split(old).join(now) : text.replace(old, () => now);
    },
    read(file) ?? '',
  );

/** What is wrong with each note that this tool call would write: [file, reason]. */
export function badNotes(root, call, env = process.env) {
  const input = call.tool_input ?? {},
    cwd = call.cwd ?? root,
    home = env.HOME || homedir();
  const folder = join(env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'projects')
    .split('\\')
    .join('/');
  const isNote = (file) => {
    const path = file.split('\\').join('/');
    return path.startsWith(`${folder}/`) && /^[^/]+\/memory\/.+\.md$/i.test(path.slice(folder.length + 1));
  };
  let all = [];
  if (call.tool_name === 'Bash' && typeof input.command === 'string') {
    if (!/memory|projects/.test(input.command) && !isNote(join(cwd, 'x.md'))) return [];
    all = writes(input.command, cwd, home);
  } else if (typeof input.file_path === 'string') {
    const file = resolve(cwd, input.file_path);
    if (!isNote(file)) return [];
    if (call.tool_name === 'Write') all = [{ file, text: String(input.content ?? '') }];
    if (call.tool_name === 'Edit') all = [{ file, text: edited(file, [input]) }];
    if (call.tool_name === 'MultiEdit') all = [{ file, text: edited(file, input.edits ?? []) }];
  }
  all = all.filter(({ file }) => isNote(file));
  if (!all.length) return [];
  const known = projects([cwd, root], home);
  return known.all.size ? all.map(({ file, text }) => [file, wrong(file, text, known)]).filter(([, why]) => why) : [];
}
