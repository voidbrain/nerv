// F-173-T44 (owner, 2026-12-30): what the owner is given to read or see stands in NERV or in its project, never in a
// temporary or stray folder. guard.mjs asks this for each write from a session (badDocuments) and for the end of each
// answer (stoppedAnswer, the Stop hook). A document, a drawing or a picture is "inside" when it lies in this project
// (and its worktrees), in a repository of the solution, or in the folder for private notes; both are settings of
// .harness.json: "guard.repositories" and "guard.privateFolder" (paths from the project, "~" allowed). Without them the
// rule covers the project alone. A throwaway file in the temporary folder is allowed until an answer points to it,
// unless the owner put or named it there. Where the guard cannot read the settings or the answer, it says so and lets
// the work go on.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { writes } from './own-notes.mjs';

const EXT = '(?:md|markdown|txt|html?|svg|png|jpe?g|gif|webp|pdf|drawio|excalidraw|mmd)';
const DOC = new RegExp(`\\.${EXT}$`, 'i');
/** The mark of this guard's message to an answer: a later answer is never stopped again for a file named after it. */
export const MARK = 'harness guard stop:';

/** The real path of a file that may not exist yet: its nearest existing folder, resolved, plus the rest. */
export function real(path) {
  const rest = [];
  let dir = resolve(path);
  while (!existsSync(dir) && dirname(dir) !== dir) {
    rest.unshift(dir.slice(dirname(dir).length + 1));
    dir = dirname(dir);
  }
  try {
    return join(realpathSync(dir), ...rest);
  } catch {
    return resolve(path);
  }
}
/** A path from `root`, compared through real paths (a symlinked checkout, /var and /private/var on macOS). */
export const inside = (root, path) => relative(real(root), real(path)).split('\\').join('/');
/** `path` is `folder` or in it, on every system (Windows writes its paths with \\). */
export const holds = (folder, path) => {
  const at = inside(folder, path);
  return !isAbsolute(at) && !/^\.\.(\/|$)/.test(at);
};
/**
 * The folders of .harness.json "guard": { repositories, privateFolder, fixedFolders, wrong, tell }. A value that is no
 * folder counts for nothing and has a line in `wrong`: it never stops the guard, which judges the call with the rest.
 */
function settings(root) {
  const at = resolve(root, '.harness.json');
  let guard = {};
  const wrong = [];
  const none = { repositories: [], privateFolder: '', fixedFolders: [], wrong };
  if (existsSync(at))
    try {
      guard = JSON.parse(readFileSync(at, 'utf8')).guard ?? {};
    } catch (e) {
      return { ...none, tell: `.harness.json cannot be read (${e.message})` };
    }
  const isFolder = (f) => typeof f === 'string' && f.trim() !== '';
  const say = (key, value, asked) =>
    wrong.push(`"guard.${key}" in .harness.json is ${asked}: ${JSON.stringify(value)} is not, and counts for nothing`);
  // one text is one folder
  const list = (key) => {
    const value = typeof guard[key] === 'string' ? [guard[key]] : (guard[key] ?? []);
    const all = Array.isArray(value) ? value : [];
    if (all !== value || !all.every(isFolder)) say(key, guard[key], 'a list of folders, such as [".."]');
    return all.filter(isFolder);
  };
  const [repositories, fixedFolders] = ['repositories', 'fixedFolders'].map(list);
  const { privateFolder = null } = guard;
  const isOne = isFolder(privateFolder);
  if (!isOne && privateFolder !== null && privateFolder !== '')
    say('privateFolder', privateFolder, 'one folder, such as "~/notes"');
  return { repositories, privateFolder: isOne ? privateFolder : '', fixedFolders, wrong };
}
const about = (key) => (line) => line.startsWith(`"guard.${key}"`);
/** What a wrong value of the settings means for the reader. */
export const wrongSetting = (line) => `harness guard: ${line}. Repair the setting; the other refusals stand.`;

/** The folder of guard.fixedFolders that holds `path`, or ''. `notes` takes what is wrong with the setting, once. */
export const fixedFolder = (root, path, notes = []) => {
  if (!path) return '';
  // settings the guard cannot read: no fixed folder is known, and badDocuments says so
  const { fixedFolders, wrong } = settings(root);
  for (const line of wrong.filter(about('fixedFolders')).map(wrongSetting)) if (!notes.includes(line)) notes.push(line);
  const full = fixedFolders.map((f) => resolve(root, f.replace(/^~(?=\/|$)/, homedir())));
  return full.find((f) => holds(f, path)) ?? '';
};

/** The folders that count as inside, or { tell } when the settings cannot be read. */
function folders(root, home) {
  const { repositories, privateFolder, wrong, tell } = settings(root);
  if (tell) return { tell };
  const own = [root];
  try {
    const list = execFileSync('git', ['-C', root, 'worktree', 'list', '--porcelain'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024,
    });
    for (const l of list.split('\n')) if (l.startsWith('worktree ')) own.push(l.slice(9));
  } catch {
    /* not a git repository: this folder alone */
  }
  const full = (f) => real(resolve(root, f.replace(/^~(?=\/|$)/, home)));
  return {
    all: [...own.map(real), ...[...repositories, privateFolder].filter(Boolean).map(full)],
    private: privateFolder && full(privateFolder),
    wrong: wrong.filter((line) => !about('fixedFolders')(line)).map(wrongSetting),
  };
}
/** The temporary folders: the system's own, and on a Mac also /tmp (which is /private/tmp). */
const temporary = (env) => [env.TMPDIR || tmpdir(), ...(process.platform === 'darwin' ? ['/tmp'] : [])].map(real);
const place = (private_) =>
  `Save it in docs/design/<record>/ (a mock, a drawing, a picture), in docs/decisions/ (a decision), in the record (a plan), or in the private folder${private_ ? ` ${private_}` : ' the project names (.harness.json "guard.privateFolder")'} (a private note), and name that path`;

/** The documents a tool call would save outside, and what the guard could not tell: { bad: [[file, why]], tell, wrong }. */
export function badDocuments(root, call, env = process.env) {
  const input = call.tool_input ?? {},
    cwd = call.cwd ?? root,
    home = env.HOME || homedir();
  let files = [];
  if (call.tool_name === 'Bash' && typeof input.command === 'string') {
    if (!new RegExp(`\\.${EXT}\\b`, 'i').test(input.command)) return { bad: [] };
    files = writes(input.command, cwd, home).map((w) => w.file);
  } else if (/^(Edit|MultiEdit|Write)$/.test(call.tool_name) && typeof input.file_path === 'string')
    files = [resolve(cwd, input.file_path)];
  files = files.filter((f) => DOC.test(f)).map(real);
  if (!files.length) return { bad: [] };
  const inside = folders(root, home);
  if (inside.tell) return { bad: [], tell: inside.tell };
  const config = real(env.CLAUDE_CONFIG_DIR || join(home, '.claude'));
  const bad = files
    .filter((f) => ![...inside.all, ...temporary(env), config].some((d) => holds(d, f)))
    .map((f) => [
      f,
      `the document ${f} is outside this project, the repositories of the solution and the private folder. ${place(inside.private)}`,
    ]);
  return { bad, wrong: inside.wrong };
}

/** The text of an entry of a transcript, and whether the owner said it. */
function said(entry) {
  const content = entry?.message?.content;
  const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content : [];
  const text = parts.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text : '')).join('\n');
  return {
    text,
    owner: entry?.message?.role === 'user' || entry?.type === 'user',
    assistant: entry?.type === 'assistant',
  };
}
/** The existing documents a text points to by path: each start of a path, the shortest prefix that exists. */
function pointedTo(text, home) {
  const found = new Set();
  for (const line of text.split('\n'))
    for (const m of line.matchAll(/(?<![\w.:~/-])(~\/|\/)(?=[\w.~-])/g)) {
      const rest = line.slice(m.index);
      const stop = rest.search(/[`"'<>]/);
      const span = stop < 0 ? rest : rest.slice(0, stop);
      for (const e of span.matchAll(new RegExp(`\\.${EXT}(?![\\w])`, 'gi'))) {
        const path = span.slice(0, e.index + e[0].length).replace(/^~(?=\/)/, home);
        if (existsSync(path)) {
          found.add(real(path));
          break;
        }
      }
    }
  return [...found];
}

/** What stops the end of an answer: the files outside it points to, or what the guard could not tell. */
function stoppedAnswer(root, input, env = process.env) {
  if (input.stop_hook_active) return { files: [] };
  const home = env.HOME || homedir();
  let raw;
  try {
    raw = readFileSync(String(input.transcript_path), 'utf8').split('\n').filter(Boolean);
  } catch (e) {
    return { files: [], tell: `the transcript cannot be read (${e.code ?? e.message})` };
  }
  const entries = [];
  for (const l of raw)
    try {
      entries.push(JSON.parse(l));
    } catch {
      /* a line that is not an entry */
    }
  if (!entries.length) return { files: [], tell: 'the transcript holds no entry the guard can read' };
  // the answer: the text of the assistant after the owner's last message (a tool result is not the owner's)
  const turns = entries.map(said);
  const isOwner = (t, e) =>
    t.owner && !(Array.isArray(e.message?.content) && e.message.content.some((p) => p?.type === 'tool_result'));
  let from = turns.length;
  while (from > 0 && !isOwner(turns[from - 1], entries[from - 1])) from--;
  const answer = turns
    .slice(from)
    .filter((t) => t.assistant)
    .map((t) => t.text)
    .join('\n');
  const folder = folders(root, home);
  if (folder.tell) return { files: [], tell: folder.tell };
  const temp = temporary(env);
  const ownerText = turns
    .filter((t, i) => isOwner(t, entries[i]) && !t.text.includes(MARK))
    .map((t) => t.text)
    .join('\n');
  const named = new Set(pointedTo(ownerText, home));
  const files = pointedTo(answer, home).filter(
    (f) =>
      DOC.test(f) &&
      !named.has(f) &&
      (temp.some((d) => holds(d, f)) || !folder.all.some((d) => holds(d, f))) &&
      !raw.some((l) => l.includes(MARK) && l.includes(f)),
  );
  return { files, private: folder.private, wrong: folder.wrong };
}
const stopMessage = (file, private_) =>
  `${MARK} the answer points to ${file}, a document outside this project and the solution. ${place(private_)}, then answer again; this answer is stopped once for that file.`;

/** The Stop hook (F-173-T44): what stops the answer of this hook call, and what the guard could not tell. */
export function stopFor(root, text) {
  let input = {};
  try {
    input = JSON.parse(text || '{}');
  } catch {
    /* not a hook call: nothing to stop */
  }
  const { files, tell, private: folder, wrong = [] } = stoppedAnswer(root, input);
  return {
    stops: files.map((f) => stopMessage(f, folder)),
    tell: tell ? [`harness guard cannot tell whether the answer points outside: ${tell}. The answer goes out.`] : wrong,
  };
}
