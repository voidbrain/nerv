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

const EXT = '(?:md|markdown|txt|html?|svg|png|jpe?g|gif|webp|pdf|drawio|excalidraw|mmd|ipynb)';
const DOC = new RegExp(`\\.${EXT}$`, 'i');
const NAMES_DOC = new RegExp(`\\.${EXT}(?!\\w)`, 'i');
const EACH_DOC = new RegExp(NAMES_DOC, 'gi');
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
    if (all !== value || !all.every(isFolder)) say(key, guard[key], 'a list of folders, such as ["../Other"]');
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
  // a relative path starts at the main checkout (the first worktree), so it means one folder from every working copy
  const main = own[1] ?? root;
  const full = (f) => real(resolve(main, f.replace(/^~(?=\/|$)/, home)));
  // a relative path that holds the main checkout would open the folder above all projects
  const above = (f) => !isAbsolute(f) && !f.startsWith('~') && holds(full(f), main);
  const beside = repositories.filter((f) => !above(f));
  for (const f of repositories.filter(above))
    wrong.push(
      `"guard.repositories" in .harness.json is a folder beside the project, such as "../Other": ${JSON.stringify(f)} opens the folder above all projects, and counts for nothing`,
    );
  return {
    all: [...own.map(real), ...[...beside, privateFolder].filter(Boolean).map(full)],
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
  } else if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(call.tool_name)) {
    const file = call.tool_name === 'NotebookEdit' ? input.notebook_path : input.file_path;
    if (typeof file === 'string') files = [resolve(cwd, file)];
  }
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

/** The text of an entry of a transcript, and whether the owner said it (a tool result, also of the user, is not theirs). */
function said(entry) {
  const content = entry?.message?.content;
  const parts = typeof content === 'string' ? [content] : Array.isArray(content) ? content : [];
  const text = parts.map((p) => (typeof p === 'string' ? p : p?.type === 'text' ? p.text : '')).join('\n');
  return {
    text,
    owner: (entry?.message?.role === 'user' || entry?.type === 'user') && !parts.some((p) => p?.type === 'tool_result'),
    assistant: entry?.type === 'assistant',
  };
}
/** The existing documents a text points to by path: each start of a path, the shortest prefix that exists. */
function pointedTo(text, home, folders = new Map()) {
  const found = new Set();
  const isThere = (folder) => {
    if (!folders.has(folder)) folders.set(folder, existsSync(folder));
    return folders.get(folder);
  };
  for (const line of text.split('\n')) {
    if (!NAMES_DOC.test(line)) continue;
    for (const m of line.matchAll(/(?<![\w.:~/-])(~\/|\/)(?=[\w.~-])/g)) {
      const rest = line.slice(m.index);
      const stop = rest.search(/[`"'<>]/);
      const span = stop < 0 ? rest : rest.slice(0, stop);
      for (const e of span.matchAll(EACH_DOC)) {
        const path = span.slice(0, e.index + e[0].length).replace(/^~(?=\/)/, home);
        // every longer path of this span goes through the same folder: without it none of them exists
        if (!isThere(path.slice(0, path.lastIndexOf('/') + 1))) break;
        if (existsSync(path)) {
          found.add(real(path));
          break;
        }
      }
    }
  }
  return [...found];
}

/** The entry of a line of a transcript, or undefined for a line that is none. */
function entryOf(line) {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}
/**
 * The text of the assistant after the owner's last message, read from the end of the transcript, and where that message
 * ends (`from`); null when there is no entry. Only a line that can be the owner's or can name a document is parsed: a long session has millions (T94).
 */
function lastAnswer(raw) {
  const texts = [];
  let some = false,
    from = 0;
  for (let end = raw.length, start; end > 0; end = start - 1) {
    start = raw.lastIndexOf(10, end - 1) + 1;
    const line = raw.toString('utf8', start, end);
    if (some && !line.includes('"user"') && !NAMES_DOC.test(line)) continue;
    const entry = entryOf(line);
    if (entry === undefined) continue;
    some = true;
    const { owner, assistant, text } = said(entry);
    if (owner) {
      from = end;
      break;
    }
    if (assistant) texts.push(text);
  }
  return some ? { text: texts.reverse().join('\n'), from } : null;
}
/** The lines of a transcript that hold `text`, without reading the others. */
function* linesWith(raw, text) {
  for (let at = raw.indexOf(text), end; at >= 0; at = raw.indexOf(text, end)) {
    end = raw.indexOf(10, at);
    if (end < 0) end = raw.length;
    yield raw.toString('utf8', raw.lastIndexOf(10, at) + 1, end);
  }
}
/** The documents the owner named anywhere in the session; a message of this guard is not the owner's. */
function namedByOwner(raw, home) {
  const named = new Set(),
    folders = new Map();
  for (const line of linesWith(raw, '"user"')) {
    if (!NAMES_DOC.test(line)) continue;
    const entry = entryOf(line);
    const { owner, text } = said(entry);
    if (owner && !text.includes(MARK)) for (const f of pointedTo(text, home, folders)) named.add(f);
  }
  return named;
}

/** What stops the end of an answer: the files outside it points to, or what the guard could not tell. */
function stoppedAnswer(root, input, env = process.env) {
  if (input.stop_hook_active) return { files: [] };
  const home = env.HOME || homedir();
  let raw;
  try {
    raw = readFileSync(String(input.transcript_path));
  } catch (e) {
    return { files: [], tell: `the transcript cannot be read (${e.code ?? e.message})` };
  }
  const answer = lastAnswer(raw);
  if (answer === null) return { files: [], tell: 'the transcript holds no entry the guard can read' };
  const folder = folders(root, home);
  if (folder.tell) return { files: [], tell: folder.tell };
  const temp = temporary(env);
  const outside = pointedTo(answer.text, home).filter(
    (f) => DOC.test(f) && (temp.some((d) => holds(d, f)) || !folder.all.some((d) => holds(d, f))),
  );
  // the rest of the session is searched only for an answer that points outside
  const named = outside.length ? namedByOwner(raw.subarray(0, answer.from), home) : new Set();
  const stopped = outside.length ? [...linesWith(raw, MARK)] : [];
  const files = outside.filter((f) => !named.has(f) && !stopped.some((l) => l.includes(f)));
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
